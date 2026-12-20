'use strict';

const { E } = require('../utils/errors');

const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Membership gate used by every conversation-scoped operation. Non-members get 404 (existence is not leaked). */
async function requireMember(q, conversationId, userId) {
  const r = await q.query(
    `select c.id, c.type, c.title, cm.role, cm.history_from_seq, cm.muted, cm.last_read_seq
       from conversations c
       join conversation_members cm on cm.conversation_id = c.id and cm.user_id = $2
      where c.id = $1`,
    [conversationId, userId],
  );
  if (!r.rows[0]) throw E.notFound('conversation_not_found', 'Conversation not found');
  return r.rows[0];
}

async function isBlockedEitherWay(q, a, b) {
  const r = await q.query(
    'select 1 from blocks where (blocker_id = $1 and blocked_id = $2) or (blocker_id = $2 and blocked_id = $1) limit 1',
    [a, b],
  );
  return r.rowCount > 0;
}

async function areFriends(q, a, b) {
  const r = await q.query(
    `select 1 from friendships where status = 'accepted'
       and least(requester_id, addressee_id) = least($1::uuid, $2::uuid)
       and greatest(requester_id, addressee_id) = greatest($1::uuid, $2::uuid)`,
    [a, b],
  );
  return r.rowCount > 0;
}

/** Inserts a message and updates conversation counters. Returns null when `clientId` was already used (duplicate send). */
async function insertMessage(q, m) {
  const r = await q.query(
    `insert into messages (conversation_id, sender_id, type, body, reply_to_id, forwarded, media_id, client_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (sender_id, client_id) where client_id is not null do nothing
     returning *`,
    [m.conversationId, m.senderId, m.type, m.body || '', m.replyToId || null, Boolean(m.forwarded), m.mediaId || null, m.clientId || null],
  );
  const row = r.rows[0];
  if (!row) return null;
  await q.query(
    `update conversations set last_message_at = $2, last_message_seq = greatest(last_message_seq, $3), updated_at = now() where id = $1`,
    [m.conversationId, row.created_at, row.seq],
  );
  if (m.type !== 'system' && m.senderId) {
    await q.query(
      `update conversation_members set last_read_seq = greatest(last_read_seq, $3), last_delivered_seq = greatest(last_delivered_seq, $3)
        where conversation_id = $1 and user_id = $2`,
      [m.conversationId, m.senderId, row.seq],
    );
  }
  return row;
}

const systemMessage = (q, conversationId, actorId, body) =>
  insertMessage(q, { conversationId, senderId: actorId, type: 'system', body });

/** Records that `userId`'s client has received everything up to the latest message (called only while the client is actively syncing). */
async function markDelivered(q, userId, conversationIds) {
  const r = await q.query(
    `update conversation_members cm set last_delivered_seq = c.last_message_seq
       from conversations c
      where c.id = cm.conversation_id and cm.user_id = $1 and cm.last_delivered_seq < c.last_message_seq
        and ($2::uuid[] is null or c.id = any($2))
      returning cm.conversation_id`,
    [userId, conversationIds || null],
  );
  if (r.rowCount) await q.query('update conversations set updated_at = now() where id = any($1)', [r.rows.map((x) => x.conversation_id)]);
}

module.exports = { escapeLike, requireMember, isBlockedEitherWay, areFriends, insertMessage, systemMessage, markDelivered };
