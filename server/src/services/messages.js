'use strict';

const { E } = require('../utils/errors');
const { requireMember, isBlockedEitherWay, areFriends, insertMessage, escapeLike, markDelivered } = require('./shared');

function createMessages({ db, config, view }) {
  const minutesSince = (d) => (Date.now() - new Date(d).getTime()) / 60000;

  async function assertCanSend(q, mem, convId, userId) {
    if (mem.type !== 'direct') return;
    const other = (await q.query('select user_id from conversation_members where conversation_id = $1 and user_id <> $2', [convId, userId])).rows[0];
    if (!other) throw E.forbidden('conversation_closed', 'The other participant is no longer in this conversation');
    if (await isBlockedEitherWay(q, userId, other.user_id)) throw E.forbidden('blocked', 'You cannot message this user');
    if (!(await areFriends(q, userId, other.user_id))) throw E.forbidden('not_friends', 'You must be friends to send messages');
  }

  async function list(user, convId, { before, limit }) {
    const mem = await requireMember(db, convId, user.id);
    await markDelivered(db, user.id, [convId]);
    const params = [convId, mem.history_from_seq, user.id, limit + 1];
    let cursor = '';
    if (before) {
      params.push(before);
      cursor = `and m.seq < $${params.length}`;
    }
    const r = await db.query(
      `select ${view.COLS} from messages m
        where m.conversation_id = $1 and m.seq > $2 ${cursor}
          and not exists (select 1 from message_hidden h where h.message_id = m.id and h.user_id = $3)
        order by m.seq desc limit $4`,
      params,
    );
    const hasMore = r.rows.length > limit;
    const rows = r.rows.slice(0, limit).reverse();
    return { messages: await view.hydrate(rows), hasMore };
  }

  async function send(user, convId, input) {
    const out = await db.tx(async (q) => {
      const mem = await requireMember(q, convId, user.id);
      if (input.clientId) {
        const dup = await q.query(`select ${view.COLS} from messages m where m.sender_id = $1 and m.client_id = $2`, [user.id, input.clientId]);
        if (dup.rows[0]) {
          if (dup.rows[0].conversation_id !== convId) throw E.conflict('client_id_reused', 'clientId was already used in another conversation');
          return { row: dup.rows[0], duplicate: true };
        }
      }
      await assertCanSend(q, mem, convId, user.id);
      if (input.replyToId) {
        const rep = await q.query('select conversation_id from messages where id = $1', [input.replyToId]);
        if (!rep.rows[0] || rep.rows[0].conversation_id !== convId) throw E.badRequest('invalid_reply', 'The message you are replying to is not in this conversation');
      }
      let type = 'text';
      let body = input.body || '';
      if (input.mediaId) {
        const m = await q.query('select * from media where id = $1 for update', [input.mediaId]);
        const media = m.rows[0];
        if (!media || media.owner_id !== user.id || media.purpose !== 'message') throw E.notFound('media_not_found', 'Media not found');
        if (media.status !== 'ready') throw E.conflict('media_not_ready', 'The upload has not been completed');
        const used = await q.query('select 1 from messages where media_id = $1 limit 1', [media.id]);
        if (used.rowCount) throw E.conflict('media_already_sent', 'This upload was already sent');
        type = media.kind;
      } else if (!body.trim()) {
        throw E.validation([{ field: 'body', message: 'is required for text messages' }]);
      }
      const row = await insertMessage(q, { conversationId: convId, senderId: user.id, type, body, replyToId: input.replyToId, mediaId: input.mediaId, clientId: input.clientId });
      if (!row) throw E.conflict('duplicate_message', 'Duplicate message');
      return { row, duplicate: false };
    });
    const [message] = await view.hydrate([out.row]);
    return { message, duplicate: out.duplicate };
  }

  async function loadVisible(q, messageId, userId) {
    const r = await q.query(
      `select m.* from messages m
         join conversation_members cm on cm.conversation_id = m.conversation_id and cm.user_id = $2
        where m.id = $1 and m.seq > cm.history_from_seq`,
      [messageId, userId],
    );
    if (!r.rows[0]) throw E.notFound('message_not_found', 'Message not found');
    return r.rows[0];
  }

  async function edit(user, messageId, body) {
    const m = await loadVisible(db, messageId, user.id);
    if (m.sender_id !== user.id) throw E.forbidden('not_sender', 'You can only edit your own messages');
    if (m.deleted_at) throw E.conflict('message_deleted', 'This message was deleted');
    if (m.type !== 'text') throw E.badRequest('not_editable', 'Only text messages can be edited');
    if (minutesSince(m.created_at) > config.limits.editWindowMinutes) throw E.forbidden('edit_window_expired', `Messages can only be edited within ${config.limits.editWindowMinutes} minutes`);
    const r = await db.query(`update messages set body = $2, edited_at = now(), updated_at = now() where id = $1 returning *`, [messageId, body]);
    return (await view.hydrate(r.rows))[0];
  }

  async function remove(user, messageId, scope) {
    const m = await loadVisible(db, messageId, user.id);
    if (scope === 'me') {
      await db.query('insert into message_hidden (message_id, user_id) values ($1,$2) on conflict do nothing', [messageId, user.id]);
      return { id: messageId, scope, deletedAt: null };
    }
    if (m.sender_id !== user.id) throw E.forbidden('not_sender', 'You can only delete your own messages for everyone');
    if (m.type === 'system') throw E.badRequest('not_deletable', 'System messages cannot be deleted');
    if (m.deleted_at) return { id: messageId, scope, deletedAt: new Date(m.deleted_at).toISOString() };
    if (minutesSince(m.created_at) > config.limits.unsendWindowMinutes) throw E.forbidden('unsend_window_expired', 'This message can no longer be deleted for everyone');
    const r = await db.query(`update messages set deleted_at = now(), body = '', updated_at = now() where id = $1 returning deleted_at`, [messageId]);
    return { id: messageId, scope, deletedAt: new Date(r.rows[0].deleted_at).toISOString() };
  }

  async function react(user, messageId, emoji) {
    const m = await loadVisible(db, messageId, user.id);
    if (m.deleted_at) throw E.conflict('message_deleted', 'This message was deleted');
    if (m.type === 'system') throw E.badRequest('not_reactable', 'You cannot react to system messages');
    await db.tx(async (q) => {
      await q.query('insert into message_reactions (message_id, user_id, emoji) values ($1,$2,$3) on conflict do nothing', [messageId, user.id, emoji]);
      await q.query('update messages set updated_at = now() where id = $1', [messageId]);
    });
    return (await view.hydrate([(await db.query('select * from messages where id = $1', [messageId])).rows[0]]))[0];
  }

  async function unreact(user, messageId, emoji) {
    await loadVisible(db, messageId, user.id);
    const r = await db.query('delete from message_reactions where message_id = $1 and user_id = $2 and emoji = $3 returning emoji', [messageId, user.id, emoji]);
    if (!r.rowCount) throw E.notFound('reaction_not_found', 'You have not reacted with that emoji');
    await db.query('update messages set updated_at = now() where id = $1', [messageId]);
    return (await view.hydrate([(await db.query('select * from messages where id = $1', [messageId])).rows[0]]))[0];
  }

  async function forward(user, messageId, conversationIds) {
    const rows = await db.tx(async (q) => {
      const src = await loadVisible(q, messageId, user.id);
      if (src.deleted_at || src.type === 'system') throw E.badRequest('not_forwardable', 'This message cannot be forwarded');
      const out = [];
      for (const cid of conversationIds) {
        const mem = await requireMember(q, cid, user.id);
        await assertCanSend(q, mem, cid, user.id);
        out.push(await insertMessage(q, { conversationId: cid, senderId: user.id, type: src.type, body: src.body, mediaId: src.media_id, forwarded: true }));
      }
      return out;
    });
    return view.hydrate(rows);
  }

  async function search(user, term, conversationId) {
    const params = [user.id, escapeLike(term)];
    let scope = '';
    if (conversationId) {
      params.push(conversationId);
      scope = `and m.conversation_id = $${params.length}`;
    }
    const r = await db.query(
      `select ${view.COLS} from messages m
         join conversation_members cm on cm.conversation_id = m.conversation_id and cm.user_id = $1
        where m.deleted_at is null and m.type <> 'system' and m.seq > cm.history_from_seq
          and m.body ilike '%' || $2 || '%' escape '\\' ${scope}
          and not exists (select 1 from message_hidden h where h.message_id = m.id and h.user_id = $1)
        order by m.seq desc limit 50`,
      params,
    );
    return view.hydrate(r.rows);
  }

  return { list, send, edit, remove, react, unreact, forward, search };
}

module.exports = { createMessages };
