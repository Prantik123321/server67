'use strict';

const crypto = require('crypto');
const { E, asyncHandler } = require('../utils/errors');

const TOKEN_TTL_MS = 20_000;
const CACHE_MAX = 5000;

function jwtExpMs(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * Authenticates a Supabase access token by asking Supabase Auth (never trusts the JWT locally).
 * Successful lookups are cached for a few seconds so polling clients do not hammer the auth provider.
 */
function createAuthMiddleware(deps) {
  const cache = new Map();
  const keyOf = (t) => crypto.createHash('sha256').update(t).digest('hex');

  const middleware = asyncHandler(async (req, res, next) => {
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
    if (!m) throw E.unauthorized('Missing or malformed Authorization header');
    const token = m[1];
    const key = keyOf(token);
    let hit = cache.get(key);
    if (!hit || hit.until <= Date.now()) {
      if (deps.jwt) await deps.jwt.check(token);
      const authUser = await deps.auth.getUser(token);
      const profile = await deps.users.ensureProfile(authUser);
      const exp = jwtExpMs(token);
      hit = { authUser, profile, until: Math.min(Date.now() + TOKEN_TTL_MS, exp ?? Infinity) };
      if (cache.size >= CACHE_MAX) cache.clear();
      cache.set(key, hit);
    }
    req.token = token;
    req.tokenKey = key;
    req.user = { id: hit.authUser.id, email: hit.authUser.email, emailConfirmed: hit.authUser.emailConfirmed, profile: hit.profile };
    next();
  });
  middleware.invalidate = (key) => cache.delete(key);
  middleware.invalidateUser = (userId) => {
    for (const [k, v] of cache) if (v.authUser.id === userId) cache.delete(k);
  };
  return middleware;
}

module.exports = { createAuthMiddleware };
