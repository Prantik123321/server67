'use strict';

/** Presence rules: nobody sees online/last-seen data the owner has hidden. `null` means "unknown / hidden". */
function presence(row, viewerId, friendSet, config) {
  const self = row.id === viewerId;
  const seen = row.last_seen_at ? new Date(row.last_seen_at).getTime() : null;
  const online = self || row.show_online
    ? seen !== null && Date.now() - seen < config.presenceWindowSeconds * 1000
    : null;
  const visible = self || row.show_last_seen === 'everyone' || (row.show_last_seen === 'friends' && friendSet.has(row.id));
  return { online, lastSeenAt: visible && seen !== null ? new Date(seen).toISOString() : null };
}

function profileDto(row, viewerId, friendSet, config) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    bio: row.bio ?? '',
    avatarUrl: row.avatar_url || null,
    ...presence(row, viewerId, friendSet, config),
  };
}

function ownProfileDto(row, email, config) {
  return {
    ...profileDto(row, row.id, new Set(), config),
    email: email || null,
    showLastSeen: row.show_last_seen,
    showOnline: row.show_online,
    notificationSettings: row.notification_settings,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

const THUMB = 'c_limit,h_480,q_auto,w_480';
const AVATAR = 'c_fill,g_auto,h_256,w_256';

function mediaDto(row, cloudinary) {
  const ready = row.status === 'ready';
  const base = {
    resourceType: row.resource_type, deliveryType: row.delivery_type, publicId: row.public_id,
    version: row.version, format: row.resource_type === 'raw' ? null : row.format,
  };
  const isAvatar = row.purpose !== 'message';
  return {
    id: row.id,
    kind: row.kind,
    purpose: row.purpose,
    mime: row.mime,
    name: row.original_name,
    bytes: Number(row.bytes ?? row.declared_bytes),
    width: row.width,
    height: row.height,
    duration: row.duration === null || row.duration === undefined ? null : Number(row.duration),
    status: row.status,
    url: ready ? cloudinary.deliveryUrl({ ...base, transformation: isAvatar ? AVATAR : undefined }) : null,
    thumbUrl: ready && row.kind === 'image' && !isAvatar ? cloudinary.deliveryUrl({ ...base, transformation: THUMB }) : null,
  };
}

module.exports = { presence, profileDto, ownProfileDto, mediaDto };
