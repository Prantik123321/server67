'use strict';

const crypto = require('crypto');
const { E } = require('../utils/errors');
const { mediaDto } = require('../models/dto');
const { requireMember } = require('./shared');

const T = (family, ext) => ({ family, ext });
const TYPES = {
  'image/jpeg': T('image', 'jpg'), 'image/png': T('image', 'png'), 'image/gif': T('image', 'gif'), 'image/webp': T('image', 'webp'),
  'video/mp4': T('video', 'mp4'), 'video/webm': T('video', 'webm'), 'video/quicktime': T('video', 'mov'),
  'audio/mpeg': T('audio', 'mp3'), 'audio/mp4': T('audio', 'm4a'), 'audio/aac': T('audio', 'aac'), 'audio/ogg': T('audio', 'ogg'),
  'audio/wav': T('audio', 'wav'), 'audio/x-wav': T('audio', 'wav'), 'audio/webm': T('audio', 'webm'),
  'application/pdf': T('document', 'pdf'), 'text/plain': T('document', 'txt'), 'text/csv': T('document', 'csv'),
  'text/markdown': T('document', 'md'), 'application/zip': T('document', 'zip'), 'application/msword': T('document', 'doc'),
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': T('document', 'docx'),
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': T('document', 'xlsx'),
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': T('document', 'pptx'),
};

function createMedia({ db, config, cloudinary }) {
  const limitFor = (purpose, kind) => (purpose === 'message' ? config.limits.maxBytes[kind] : config.limits.maxBytes.avatar);
  const resourceTypeOf = (kind) => (kind === 'image' ? 'image' : kind === 'document' ? 'raw' : 'video');
  const dto = (row) => mediaDto(row, cloudinary);

  function rules() {
    return {
      maxBytes: config.limits.maxBytes,
      allowedMimeTypes: Object.fromEntries(Object.entries(TYPES).map(([m, v]) => [m, v.family])),
      mediaEnabled: cloudinary.enabled,
    };
  }

  async function authorizeUpload(user, input) {
    const mime = input.mimeType.split(';')[0].trim().toLowerCase();
    const t = TYPES[mime];
    if (!t) throw E.unsupported(`Files of type "${mime}" are not supported`);
    let kind = t.family;
    if (input.kind) {
      if (input.kind === 'voice' && t.family === 'audio') kind = 'voice';
      else if (input.kind !== t.family) throw E.badRequest('kind_mismatch', `File type ${mime} cannot be sent as ${input.kind}`);
    }
    if (input.purpose !== 'message' && kind !== 'image') throw E.unsupported('Profile and group pictures must be images');
    const limit = limitFor(input.purpose, kind);
    if (input.bytes > limit) throw E.tooLarge(`File is too large (maximum ${Math.floor(limit / 1048576)} MB for ${kind})`);

    let conversationId = null;
    if (input.purpose === 'message' || input.purpose === 'group_avatar') {
      if (!input.conversationId) throw E.validation([{ field: 'conversationId', message: 'is required for this purpose' }]);
      const mem = await requireMember(db, input.conversationId, user.id);
      if (input.purpose === 'group_avatar' && (mem.type !== 'group' || mem.role !== 'admin')) {
        throw E.forbidden('not_admin', 'Only group administrators can change the group picture');
      }
      conversationId = input.conversationId;
    }
    const delivery = input.purpose === 'message' ? 'authenticated' : 'upload';
    const resourceType = resourceTypeOf(kind);
    const folder = input.purpose === 'message' ? user.id : 'avatars';
    const publicId = `nodeshare/${folder}/${crypto.randomUUID()}${resourceType === 'raw' ? `.${t.ext}` : ''}`;
    const upload = cloudinary.authorizeUpload({ publicId, resourceType, deliveryType: delivery });
    const name = input.fileName.replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200);
    const r = await db.query(
      `insert into media (owner_id, purpose, kind, conversation_id, public_id, resource_type, delivery_type, mime, original_name, declared_bytes)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
      [user.id, input.purpose, kind, conversationId, publicId, resourceType, delivery, mime, name, input.bytes],
    );
    return { media: dto(r.rows[0]), upload: { ...upload, resourceType, fileField: 'file' } };
  }

  async function complete(user, mediaId) {
    const r = await db.query('select * from media where id = $1 and owner_id = $2', [mediaId, user.id]);
    const row = r.rows[0];
    if (!row) throw E.notFound('media_not_found', 'Media not found');
    if (row.status === 'ready') return dto(row);
    const asset = await cloudinary.verifyAsset({ resourceType: row.resource_type, deliveryType: row.delivery_type, publicId: row.public_id });
    if (!asset) throw E.conflict('upload_not_found', 'The upload has not completed yet; please retry the upload');
    if (Number(asset.bytes) > limitFor(row.purpose, row.kind)) {
      await cloudinary.deleteAsset({ resourceType: row.resource_type, deliveryType: row.delivery_type, publicId: row.public_id }).catch(() => {});
      await db.query('delete from media where id = $1', [row.id]);
      throw E.tooLarge('The uploaded file exceeds the allowed size and was removed');
    }
    const u = await db.query(
      `update media set status = 'ready', bytes = $2, format = $3, version = $4, width = $5, height = $6, duration = $7, completed_at = now()
        where id = $1 returning *`,
      [row.id, asset.bytes, asset.format, asset.version, asset.width, asset.height, asset.duration],
    );
    return dto(u.rows[0]);
  }

  /** A user may read media they own, public avatars, or media attached to a live message of a conversation they belong to. */
  async function get(user, mediaId) {
    const r = await db.query(
      `select m.* from media m where m.id = $1 and (
         m.owner_id = $2
         or (m.status = 'ready' and m.delivery_type = 'upload')
         or (m.status = 'ready' and exists (
              select 1 from messages msg
                join conversation_members cm on cm.conversation_id = msg.conversation_id and cm.user_id = $2
               where msg.media_id = m.id and msg.deleted_at is null and msg.seq > cm.history_from_seq)))`,
      [mediaId, user.id],
    );
    if (!r.rows[0]) throw E.notFound('media_not_found', 'Media not found');
    return dto(r.rows[0]);
  }

  async function abort(user, mediaId) {
    const r = await db.query('select * from media where id = $1 and owner_id = $2', [mediaId, user.id]);
    const row = r.rows[0];
    if (!row) throw E.notFound('media_not_found', 'Media not found');
    const used = await db.query('select 1 from messages where media_id = $1 limit 1', [row.id]);
    const avatar = await db.query(
      'select 1 from profiles where avatar_media_id = $1 union all select 1 from conversations where avatar_url is not null and avatar_url like $2 limit 1',
      [row.id, `%/${row.public_id}.%`],
    );
    if (used.rowCount || avatar.rowCount) throw E.conflict('media_in_use', 'This media is in use and cannot be discarded');
    await db.query('delete from media where id = $1', [row.id]);
    try {
      await cloudinary.deleteAsset({ resourceType: row.resource_type, deliveryType: row.delivery_type, publicId: row.public_id });
    } catch (err) {
      console.error('[media] asset cleanup failed:', err.code || err.message);
    }
    return { deleted: true };
  }

  return { rules, authorizeUpload, complete, get, abort, dto };
}

module.exports = { createMedia, TYPES };
