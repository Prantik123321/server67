'use strict';

const APP_ORIGIN = 'app://nodeshare';

/** Strict Content Security Policy; connect-src is limited to the configured API origin and Cloudinary. */
function buildCsp(apiOrigin) {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob: https://res.cloudinary.com",
    "media-src 'self' blob: https://res.cloudinary.com",
    "font-src 'self'",
    `connect-src 'self' ${apiOrigin || ''} https://api.cloudinary.com https://res.cloudinary.com`.replace(/\s+/g, ' ').trim(),
    'frame-src blob:',
    'object-src blob:',
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const isTrustedSender = (event) => {
  const url = event?.senderFrame?.url || '';
  return url === `${APP_ORIGIN}/` || url.startsWith(`${APP_ORIGIN}/`);
};

/** Only plain https links may be opened in the system browser. */
function isSafeExternalUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password;
  } catch {
    return false;
  }
}

function validateNotification(p) {
  if (!p || typeof p !== 'object') return null;
  const title = typeof p.title === 'string' ? p.title.slice(0, 80) : '';
  const body = typeof p.body === 'string' ? p.body.slice(0, 200) : '';
  const conversationId = typeof p.conversationId === 'string' && /^[0-9a-f-]{36}$/i.test(p.conversationId) ? p.conversationId : null;
  return title ? { title, body, conversationId } : null;
}

function validateSession(s) {
  if (!s || typeof s !== 'object') return null;
  const ok = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  if (!ok(s.accessToken, 4096) || !ok(s.refreshToken, 1024) || !Number.isFinite(s.expiresAt)) return null;
  return {
    accessToken: s.accessToken, refreshToken: s.refreshToken, expiresAt: s.expiresAt,
    user: s.user && typeof s.user.id === 'string' ? { id: s.user.id, email: String(s.user.email || '') } : null,
  };
}

module.exports = { APP_ORIGIN, buildCsp, isTrustedSender, isSafeExternalUrl, validateNotification, validateSession };
