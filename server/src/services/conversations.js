'use strict';

const { E } = require('../utils/errors');
const { profileDto, mediaDto } = require('../models/dto');
const { requireMember, isBlockedEitherWay, areFriends, systemMessage } = require('./shared');

function createConversations({ db, config, cloudinary, users, view }) {
  /** Conversation summaries for one user: members (privacy-filtered), unread count, last message. */
  async function summaries(userId, { ids, since } = {}, q = db) {
    const params = [userId];
    let where = '';
    if (ids) {
      params.push(ids);
      where += ` and c.id = any($${params.length})`;
    }
    if (since) {
      params.push(since);
      where += ` and c.updated_at > $${params.length}`;
    }
    const { rows } = await q.query(
      `select c.id, c.type, c.title, c.avatar_url, c.created_by, c.created_at, c.updated_at, c.last_message_at,
              me.role, me.muted, me.last_read_seq,
              (select count(*) from messages m
                where m.conversation_id = c.id and m.seq > me.last_read_seq and m.seq > me.history_from_seq
                  and m.sender_id is distinct from $1 and m.deleted_at is null and m.type <> 'system')::int as unread,
              (select m.id from messages m
                where m.conversation_id = c.id and m.seq > me.history_from_seq
                  and not exists (select 1 from message_hidden h where h.message_id = m.id and h.user_id = $1)
                order by m.seq desc limit 1) as last_message_id
         from conversations c
         join conversation_members me on me.conversation_id = c.id and me.user_id = $1
        where true ${where}
        order by coalesce(c.last_message_at, c.created_at) desc`,
      params,
    );
    if (!rows.length) return [];
    const cids = rows.map((r) => r.id);
    const mem = (await q.query(
      `select cm.conversation_id, cm.role, cm.last_read_seq, cm.last_delivered_seq,
              p.id, p.username, p.display_name, p.bio, p.avatar_url, p.last_seen_at, p.show_last_seen, p.show_online
         from conversation_members cm join profiles p on p.id = cm.user_id
        where cm.conversation_id = any($1) order by cm.joined_at`,
      [cids],
    )).rows;
    const friendSet = await users.getFriendSet(userId, q);
    const byConv = new Map();
    for (const m of mem) {
      if (!byConv.has(m.conversation_id)) byConv.set(m.conversation_id, []);
      byConv.get(m.conversation_id).push({
        userId: m.id, role: m.role, lastReadSeq: Number(m.last_read_seq), lastDeliveredSeq: Number(m.last_delivered_seq),
        profile: profileDto(m, userId, friendSet, config),
      });
    }
    const lastIds = rows.map((r) => r.last_message_id).filter(Boolean);
    const lastRows = lastIds.length ? (await q.query(`select ${view.COLS} from messages m where m.id = any($1)`, [lastIds])).rows : [];
    const lastMap = new Map((await view.hydrate(lastRows, q)).map((m) => [m.id, m]));
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      avatarUrl: r.avatar_url,
      createdBy: r.created_by,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
      lastMessageAt: r.last_message_at ? new Date(r.last_message_at).toISOString() : null,
      role: r.role,
      muted: r.muted,
      unreadCount: r.unread,
      members: byConv.get(r.id) || [],
      lastMessage: r.last_message_id ? lastMap.get(r.last_message_id) || null : null,
    }));
  }

  const one = async (userId, id, q = db) => (await summaries(userId, { ids: [id] }, q))[0];
  const list = (userId) => summaries(userId);
  const get = async (userId, id) => {
    await requireMember(db, id, userId);
    return one(userId, id);
  };

  async function displayNames(q, ids) {
    const r = await q.query('select id, display_name from profiles where id = any($1)', [ids]);
    return new Map(r.rows.map((x) => [x.id, x.display_name]));
  }

  async function createDirect(user, otherId) {
    if (otherId === user.id) throw E.badRequest('invalid_target', 'You cannot start a conversation with yourself');
    const other = await db.query('select 1 from profiles where id = $1', [otherId]);
    const theyBlocked = await db.query('select 1 from blocks where blocker_id = $1 and blocked_id = $2', [otherId, user.id]);
    if (!other.rowCount || theyBlocked.rowCount) throw E.notFound('user_not_found', 'User not found');
    if (await isBlockedEitherWay(db, user.id, otherId)) throw E.forbidden('blocked', 'Unblock this user to message them');
    if (!(await areFriends(db, user.id, otherId))) throw E.forbidden('not_friends', 'You can only start conversations with friends');
    const key = [user.id, otherId].sort().join(':');
    const id = await db.tx(async (q) => {
      let r = await q.query(`insert into conversations (type, direct_key, created_by) values ('direct', $1, $2) on conflict (direct_key) do nothing returning id`, [key, user.id]);
      if (!r.rows[0]) r = await q.query('select id from conversations where direct_key = $1', [key]);
      await q.query(
        `insert into conversation_members (conversation_id, user_id) values ($1,$2),($1,$3) on conflict do nothing`,
        [r.rows[0].id, user.id, otherId],
      );
      return r.rows[0].id;
    });
    return one(user.id, id);
  }

  async function assertCanBeAdded(q, adderId, targetId) {
    const exists = await q.query('select 1 from profiles where id = $1', [targetId]);
    if (!exists.rowCount) throw E.notFound('user_not_found', `User ${targetId} not found`);
    if ((await isBlockedEitherWay(q, adderId, targetId)) || !(await areFriends(q, adderId, targetId))) {
      throw E.forbidden('cannot_add_user', 'Only friends you have not blocked can be added to a group');
    }
  }

  async function createGroup(user, { title, memberIds }) {
    const others = [...new Set(memberIds)].filter((id) => id !== user.id);
    if (others.length + 1 > config.limits.maxGroupMembers) throw E.badRequest('too_many_members', `Groups can have at most ${config.limits.maxGroupMembers} members`);
    const id = await db.tx(async (q) => {
      for (const m of others) await assertCanBeAdded(q, user.id, m);
      const c = await q.query(`insert into conversations (type, title, created_by) values ('group', $1, $2) returning id`, [title, user.id]);
      const cid = c.rows[0].id;
      await q.query(`insert into conversation_members (conversation_id, user_id, role) values ($1, $2, 'admin')`, [cid, user.id]);
      for (const m of others) await q.query(`insert into conversation_members (conversation_id, user_id) values ($1, $2)`, [cid, m]);
      await systemMessage(q, cid, user.id, `${user.profile.display_name} created the group "${title}"`);
      return cid;
    });
    return one(user.id, id);
  }

  const requireAdminGroup = async (q, convId, userId) => {
    const mem = await requireMember(q, convId, userId);
    if (mem.type !== 'group') throw E.badRequest('not_group', 'This action is only available in group conversations');
    if (mem.role !== 'admin') throw E.forbidden('not_admin', 'Only group administrators can do this');
    return mem;
  };

  async function update(user, convId, patch) {
    const mem = await requireAdminGroup(db, convId, user.id);
    await db.tx(async (q) => {
      if (patch.title !== undefined && patch.title !== mem.title) {
        await q.query('update conversations set title = $2, updated_at = now() where id = $1', [convId, patch.title]);
        await systemMessage(q, convId, user.id, `${user.profile.display_name} renamed the group to "${patch.title}"`);
      }
      if (patch.avatarMediaId !== undefined) {
        if (patch.avatarMediaId === null) {
          await q.query('update conversations set avatar_url = null, updated_at = now() where id = $1', [convId]);
        } else {
          const m = await q.query(
            `select * from media where id = $1 and owner_id = $2 and purpose = 'group_avatar' and conversation_id = $3 and status = 'ready'`,
            [patch.avatarMediaId, user.id, convId],
          );
          if (!m.rows[0]) throw E.notFound('media_not_found', 'Group picture upload not found or not completed');
          await q.query('update conversations set avatar_url = $2, updated_at = now() where id = $1', [convId, mediaDto(m.rows[0], cloudinary).url]);
        }
      }
    });
    return one(user.id, convId);
  }

  async function addMember(user, convId, targetId) {
    await requireAdminGroup(db, convId, user.id);
    await db.tx(async (q) => {
      const dup = await q.query('select 1 from conversation_members where conversation_id = $1 and user_id = $2', [convId, targetId]);
      if (dup.rowCount) throw E.conflict('already_member', 'This user is already a member');
      const cnt = await q.query('select count(*)::int as n from conversation_members where conversation_id = $1', [convId]);
      if (cnt.rows[0].n + 1 > config.limits.maxGroupMembers) throw E.badRequest('too_many_members', `Groups can have at most ${config.limits.maxGroupMembers} members`);
      await assertCanBeAdded(q, user.id, targetId);
      await q.query(
        `insert into conversation_members (conversation_id, user_id, history_from_seq, last_read_seq, last_delivered_seq)
         select c.id, $2, c.last_message_seq, c.last_message_seq, c.last_message_seq from conversations c where c.id = $1`,
        [convId, targetId],
      );
      const names = await displayNames(q, [targetId]);
      await systemMessage(q, convId, user.id, `${user.profile.display_name} added ${names.get(targetId)}`);
    });
    return one(user.id, convId);
  }

  async function removeMember(user, convId, targetId) {
    const mem = await requireMember(db, convId, user.id);
    if (mem.type !== 'group') throw E.badRequest('not_group', 'This action is only available in group conversations');
    const self = targetId === user.id;
    if (!self && mem.role !== 'admin') throw E.forbidden('not_admin', 'Only group administrators can remove members');
    const result = await db.tx(async (q) => {
      const t = await q.query('select role from conversation_members where conversation_id = $1 and user_id = $2 for update', [convId, targetId]);
      if (!t.rows[0]) throw E.notFound('member_not_found', 'That user is not a member of this group');
      if (!self && t.rows[0].role === 'admin') throw E.forbidden('cannot_remove_admin', 'Demote this administrator before removing them');
      const names = await displayNames(q, [targetId]);
      await systemMessage(q, convId, user.id, self ? `${user.profile.display_name} left the group` : `${user.profile.display_name} removed ${names.get(targetId)}`);
      await q.query('delete from conversation_members where conversation_id = $1 and user_id = $2', [convId, targetId]);
      const left = await q.query('select user_id, role from conversation_members where conversation_id = $1 order by joined_at', [convId]);
      if (!left.rowCount) {
        await q.query('delete from conversations where id = $1', [convId]);
        return { deletedConversation: true };
      }
      if (!left.rows.some((r) => r.role === 'admin')) {
        await q.query(`update conversation_members set role = 'admin' where conversation_id = $1 and user_id = $2`, [convId, left.rows[0].user_id]);
      }
      return { deletedConversation: false };
    });
    return { removed: true, userId: targetId, ...result };
  }

  async function setRole(user, convId, targetId, role) {
    await requireAdminGroup(db, convId, user.id);
    await db.tx(async (q) => {
      const t = await q.query('select role from conversation_members where conversation_id = $1 and user_id = $2 for update', [convId, targetId]);
      if (!t.rows[0]) throw E.notFound('member_not_found', 'That user is not a member of this group');
      if (t.rows[0].role === role) return;
      if (role === 'member') {
        const admins = await q.query(`select count(*)::int as n from conversation_members where conversation_id = $1 and role = 'admin'`, [convId]);
        if (admins.rows[0].n <= 1) throw E.conflict('last_admin', 'A group needs at least one administrator');
      }
      await q.query('update conversation_members set role = $3 where conversation_id = $1 and user_id = $2', [convId, targetId, role]);
      const names = await displayNames(q, [targetId]);
      await systemMessage(q, convId, user.id, role === 'admin' ? `${names.get(targetId)} is now an administrator` : `${names.get(targetId)} is no longer an administrator`);
    });
    return one(user.id, convId);
  }

  async function setMuted(user, convId, muted) {
    await requireMember(db, convId, user.id);
    await db.query('update conversation_members set muted = $3 where conversation_id = $1 and user_id = $2', [convId, user.id, muted]);
    return { conversationId: convId, muted };
  }

  async function markRead(user, convId, seq) {
    const mem = await requireMember(db, convId, user.id);
    const r = await db.query(
      `update conversation_members cm set
         last_read_seq = greatest(cm.last_read_seq, least(coalesce($3::bigint, c.last_message_seq), c.last_message_seq)),
         last_delivered_seq = greatest(cm.last_delivered_seq, least(coalesce($3::bigint, c.last_message_seq), c.last_message_seq))
        from conversations c
       where c.id = cm.conversation_id and cm.conversation_id = $1 and cm.user_id = $2
       returning cm.last_read_seq`,
      [convId, user.id, seq ?? null],
    );
    const now = Number(r.rows[0].last_read_seq);
    if (now > Number(mem.last_read_seq)) await db.query('update conversations set updated_at = now() where id = $1', [convId]);
    return { conversationId: convId, lastReadSeq: now };
  }

  async function typing(user, convId) {
    await requireMember(db, convId, user.id);
    await db.query(
      `insert into typing_events (conversation_id, user_id, expires_at) values ($1,$2, now() + interval '6 seconds')
       on conflict (conversation_id, user_id) do update set expires_at = excluded.expires_at`,
      [convId, user.id],
    );
    await db.query(`delete from typing_events where expires_at < now() - interval '1 minute'`);
    return { ok: true };
  }

  return { summaries, list, get, createDirect, createGroup, update, addMember, removeMember, setRole, setMuted, markRead, typing };
}

module.exports = { createConversations };
