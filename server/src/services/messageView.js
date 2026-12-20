'use strict';

const { mediaDto } = require('../models/dto');

const COLS = `m.id, m.seq, m.conversation_id, m.sender_id, m.type, m.body, m.reply_to_id, m.forwarded, m.media_id,
              m.client_id, m.edited_at, m.deleted_at, m.created_at, m.updated_at`;
const iso = (d) => (d ? new Date(d).toISOString() : null);

/** Turns message rows into API objects (reply previews, media with signed URLs, aggregated reactions). */
function createMessageView({ db, cloudinary }) {
  async function hydrate(rows, q = db) {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const replyIds = [...new Set(rows.map((r) => r.reply_to_id).filter(Boolean))];
    const mediaIds = [...new Set(rows.filter((r) => r.media_id && !r.deleted_at).map((r) => r.media_id))];
    const replies = replyIds.length ? (await q.query('select id, sender_id, type, body, deleted_at from messages where id = any($1)', [replyIds])).rows : [];
    const media = mediaIds.length ? (await q.query('select * from media where id = any($1)', [mediaIds])).rows : [];
    const rx = (await q.query(
      `select message_id, emoji, array_agg(user_id order by created_at) as users
         from message_reactions where message_id = any($1) group by message_id, emoji`,
      [ids],
    )).rows;
    const replyMap = new Map(replies.map((r) => [r.id, r]));
    const mediaMap = new Map(media.map((r) => [r.id, r]));
    const rxMap = new Map();
    for (const r of rx) {
      if (!rxMap.has(r.message_id)) rxMap.set(r.message_id, []);
      rxMap.get(r.message_id).push({ emoji: r.emoji, userIds: r.users });
    }
    return rows.map((r) => {
      const rep = r.reply_to_id ? replyMap.get(r.reply_to_id) : null;
      const deleted = Boolean(r.deleted_at);
      return {
        id: r.id,
        seq: Number(r.seq),
        conversationId: r.conversation_id,
        senderId: r.sender_id,
        type: r.type,
        body: deleted ? '' : r.body,
        replyTo: rep
          ? { id: rep.id, senderId: rep.sender_id, type: rep.type, deleted: Boolean(rep.deleted_at), body: rep.deleted_at ? '' : rep.body.slice(0, 140) }
          : null,
        forwarded: r.forwarded,
        media: !deleted && r.media_id && mediaMap.get(r.media_id) ? mediaDto(mediaMap.get(r.media_id), cloudinary) : null,
        reactions: deleted ? [] : rxMap.get(r.id) || [],
        editedAt: iso(r.edited_at),
        deletedAt: iso(r.deleted_at),
        createdAt: iso(r.created_at),
        updatedAt: iso(r.updated_at),
        clientId: r.client_id,
      };
    });
  }
  return { hydrate, COLS };
}

module.exports = { createMessageView };
