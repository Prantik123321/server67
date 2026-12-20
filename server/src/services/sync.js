'use strict';

const { presence } = require('../models/dto');
const { markDelivered } = require('./shared');

const OVERLAP_MS = 5000; // now() is transaction-start time, so re-read a short window; clients de-duplicate by id.
const PAGE = 200;

/**
 * Cursor-based incremental sync. Works on serverless hosts (no persistent sockets).
 * Also acts as the presence heartbeat and the point at which delivery is recorded.
 */
function createSync({ db, config, conversations, users, view }) {
  async function sync(userId, since) {
    const serverTime = (await db.query('select clock_timestamp() as t')).rows[0].t.toISOString();
    await db.query(
      `update profiles set last_seen_at = now() where id = $1 and (last_seen_at is null or last_seen_at < now() - interval '10 seconds')`,
      [userId],
    );
    await markDelivered(db, userId, null);

    const ids = (await db.query('select conversation_id from conversation_members where user_id = $1', [userId])).rows.map((r) => r.conversation_id);
    const out = { cursor: serverTime, serverTime, truncated: false, messages: [], conversations: [], conversationIds: ids, typing: [], presence: [], friendsVersion: '' };

    if (since) {
      const from = new Date(Date.parse(since) - OVERLAP_MS).toISOString();
      const msgs = await db.query(
        `select ${view.COLS} from messages m
           join conversation_members cm on cm.conversation_id = m.conversation_id and cm.user_id = $1
          where m.updated_at > $2 and m.seq > cm.history_from_seq
            and not exists (select 1 from message_hidden h where h.message_id = m.id and h.user_id = $1)
          order by m.updated_at asc limit ${PAGE + 1}`,
        [userId, from],
      );
      if (msgs.rows.length > PAGE) out.truncated = true;
      else out.messages = await view.hydrate(msgs.rows);
      out.conversations = await conversations.summaries(userId, { since: from });
    }

    const typing = await db.query(
      `select t.conversation_id, t.user_id from typing_events t
         join conversation_members cm on cm.conversation_id = t.conversation_id and cm.user_id = $1
        where t.expires_at > now() and t.user_id <> $1`,
      [userId],
    );
    out.typing = typing.rows.map((t) => ({ conversationId: t.conversation_id, userId: t.user_id }));

    const friendSet = await users.getFriendSet(userId);
    const pres = await db.query(
      `select p.id, p.last_seen_at, p.show_last_seen, p.show_online from profiles p
        where p.id in (
          select case when requester_id = $1 then addressee_id else requester_id end
            from friendships where status = 'accepted' and (requester_id = $1 or addressee_id = $1)
          union
          select cm2.user_id from conversation_members cm1
            join conversation_members cm2 on cm2.conversation_id = cm1.conversation_id and cm2.user_id <> $1
           where cm1.user_id = $1)
        limit 500`,
      [userId],
    );
    out.presence = pres.rows.map((p) => ({ userId: p.id, ...presence(p, userId, friendSet, config) }));

    const fv = await db.query(
      `select count(*)::int as c, coalesce(extract(epoch from max(updated_at)), 0)::text as m from friendships where requester_id = $1 or addressee_id = $1`,
      [userId],
    );
    const bv = await db.query('select count(*)::int as c from blocks where blocker_id = $1', [userId]);
    out.friendsVersion = `${fv.rows[0].c}:${fv.rows[0].m}:${bv.rows[0].c}`;
    return out;
  }
  return { sync };
}

module.exports = { createSync };
