'use strict';

const { E } = require('../utils/errors');
const { profileDto } = require('../models/dto');
const { isBlockedEitherWay } = require('./shared');

function createFriends({ db, config, users }) {
  const pairWhere = `least(requester_id, addressee_id) = least($1::uuid, $2::uuid) and greatest(requester_id, addressee_id) = greatest($1::uuid, $2::uuid)`;

  async function list(userId) {
    const friendSet = await users.getFriendSet(userId);
    const out = { friends: [], incoming: [], outgoing: [], blocked: [] };
    const rows = await db.query(
      `select f.id as friendship_id, f.status, f.requester_id, f.created_at, f.updated_at, p.id, p.username, p.display_name, p.bio,
              p.avatar_url, p.last_seen_at, p.show_last_seen, p.show_online
         from friendships f
         join profiles p on p.id = case when f.requester_id = $1 then f.addressee_id else f.requester_id end
        where f.requester_id = $1 or f.addressee_id = $1
        order by f.updated_at desc`,
      [userId],
    );
    for (const row of rows.rows) {
      const profile = profileDto(row, userId, friendSet, config);
      const base = { id: row.friendship_id, createdAt: new Date(row.created_at).toISOString(), profile };
      if (row.status === 'accepted') out.friends.push({ ...base, since: new Date(row.updated_at).toISOString() });
      else if (row.requester_id === userId) out.outgoing.push(base);
      else out.incoming.push(base);
    }
    const bl = await db.query(
      `select b.created_at, p.* from blocks b join profiles p on p.id = b.blocked_id where b.blocker_id = $1 order by b.created_at desc`,
      [userId],
    );
    out.blocked = bl.rows.map((row) => ({ blockedAt: new Date(row.created_at).toISOString(), profile: profileDto(row, userId, new Set(), config) }));
    return out;
  }

  async function sendRequest(userId, targetId) {
    if (userId === targetId) throw E.badRequest('invalid_target', 'You cannot send a friend request to yourself');
    const t = await db.query('select 1 from profiles where id = $1', [targetId]);
    const theyBlockedMe = await db.query('select 1 from blocks where blocker_id = $1 and blocked_id = $2', [targetId, userId]);
    if (!t.rowCount || theyBlockedMe.rowCount) throw E.notFound('user_not_found', 'User not found');
    const iBlocked = await db.query('select 1 from blocks where blocker_id = $1 and blocked_id = $2', [userId, targetId]);
    if (iBlocked.rowCount) throw E.conflict('user_blocked', 'Unblock this user before sending a friend request');
    const ex = (await db.query(`select * from friendships where ${pairWhere}`, [userId, targetId])).rows[0];
    if (ex) {
      if (ex.status === 'accepted') throw E.conflict('already_friends', 'You are already friends');
      if (ex.requester_id === userId) throw E.conflict('request_exists', 'A friend request is already pending');
      const up = await db.query(`update friendships set status = 'accepted', updated_at = now() where id = $1 returning id`, [ex.id]);
      return { id: up.rows[0].id, status: 'accepted', autoAccepted: true };
    }
    try {
      const r = await db.query('insert into friendships (requester_id, addressee_id) values ($1,$2) returning id', [userId, targetId]);
      return { id: r.rows[0].id, status: 'pending', autoAccepted: false };
    } catch (err) {
      if (err.code === '23505') throw E.conflict('request_exists', 'A friend request already exists');
      throw err;
    }
  }

  async function accept(userId, requestId) {
    const r = await db.query(
      `update friendships f set status = 'accepted', updated_at = now()
        where f.id = $1 and f.addressee_id = $2 and f.status = 'pending'
          and not exists (select 1 from blocks b where (b.blocker_id = f.requester_id and b.blocked_id = f.addressee_id)
                                                     or (b.blocker_id = f.addressee_id and b.blocked_id = f.requester_id))
        returning id, requester_id`,
      [requestId, userId],
    );
    if (!r.rows[0]) throw E.notFound('request_not_found', 'Friend request not found');
    return { id: r.rows[0].id, status: 'accepted', friendId: r.rows[0].requester_id };
  }

  async function reject(userId, requestId) {
    const r = await db.query(`delete from friendships where id = $1 and addressee_id = $2 and status = 'pending' returning id`, [requestId, userId]);
    if (!r.rows[0]) throw E.notFound('request_not_found', 'Friend request not found');
    return { id: requestId, status: 'rejected' };
  }

  async function cancel(userId, requestId) {
    const r = await db.query(`delete from friendships where id = $1 and requester_id = $2 and status = 'pending' returning id`, [requestId, userId]);
    if (!r.rows[0]) throw E.notFound('request_not_found', 'Friend request not found');
    return { id: requestId, status: 'cancelled' };
  }

  async function remove(userId, friendId) {
    const r = await db.query(`delete from friendships where status = 'accepted' and ${pairWhere} returning id`, [userId, friendId]);
    if (!r.rows[0]) throw E.notFound('not_friends', 'You are not friends with this user');
    return { removed: true };
  }

  async function block(userId, targetId) {
    if (userId === targetId) throw E.badRequest('invalid_target', 'You cannot block yourself');
    const t = await db.query('select 1 from profiles where id = $1', [targetId]);
    if (!t.rowCount) throw E.notFound('user_not_found', 'User not found');
    await db.tx(async (q) => {
      await q.query('insert into blocks (blocker_id, blocked_id) values ($1,$2) on conflict do nothing', [userId, targetId]);
      await q.query(`delete from friendships where ${pairWhere}`, [userId, targetId]);
    });
    return { blocked: true };
  }

  async function unblock(userId, targetId) {
    const r = await db.query('delete from blocks where blocker_id = $1 and blocked_id = $2 returning blocked_id', [userId, targetId]);
    if (!r.rows[0]) throw E.notFound('not_blocked', 'This user is not blocked');
    return { blocked: false };
  }

  return { list, sendRequest, accept, reject, cancel, remove, block, unblock, isBlockedEitherWay };
}

module.exports = { createFriends };
