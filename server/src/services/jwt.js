'use strict';

const crypto = require('crypto');
const { E } = require('../utils/errors');

const b64 = (s) => Buffer.from(s, 'base64url');

/**
 * Optional local JWT pre-check using Supabase signing keys (JWKS: ES256/RS256) or the legacy JWT secret (HS256).
 * It cheaply rejects forged / expired tokens without a network call. Session revocation is still decided by Supabase Auth.
 * If the key set cannot be fetched the check is skipped (fail-open to the provider lookup), never fail-closed.
 */
function createJwtVerifier(config, fetchImpl = fetch) {
  const { jwksUrl, jwtSecret } = config.supabase;
  const enabled = Boolean(jwksUrl || jwtSecret);
  let keys = null;
  let fetchedAt = 0;

  async function loadKeys(force) {
    if (!jwksUrl) return [];
    if (!force && keys && Date.now() - fetchedAt < 10 * 60_000) return keys;
    try {
      const res = await fetchImpl(jwksUrl, { headers: { apikey: config.supabase.publishableKey }, signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`status ${res.status}`);
      keys = (await res.json()).keys || [];
      fetchedAt = Date.now();
    } catch (err) {
      console.warn('[jwt] JWKS fetch failed, falling back to provider lookup:', err.message);
      return keys || [];
    }
    return keys;
  }

  async function check(token) {
    if (!enabled) return;
    const parts = token.split('.');
    if (parts.length !== 3) throw E.unauthorized('Your session has expired, please sign in again', 'session_expired');
    let header; let payload;
    try {
      header = JSON.parse(b64(parts[0]).toString());
      payload = JSON.parse(b64(parts[1]).toString());
    } catch {
      throw E.unauthorized('Your session has expired, please sign in again', 'session_expired');
    }
    const data = Buffer.from(`${parts[0]}.${parts[1]}`);
    const sig = b64(parts[2]);
    let valid = null; // null = could not verify
    try {
      if (header.alg === 'HS256' && jwtSecret) {
        const mac = crypto.createHmac('sha256', jwtSecret).update(data).digest();
        valid = mac.length === sig.length && crypto.timingSafeEqual(mac, sig);
      } else if (['ES256', 'RS256'].includes(header.alg) && jwksUrl) {
        let list = await loadKeys(false);
        let jwk = list.find((k) => k.kid === header.kid);
        if (!jwk && header.kid) jwk = (await loadKeys(true)).find((k) => k.kid === header.kid);
        if (jwk) {
          const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
          valid = header.alg === 'ES256'
            ? crypto.verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, sig)
            : crypto.verify('sha256', data, key, sig);
        }
      }
    } catch {
      valid = null;
    }
    if (valid === false) throw E.unauthorized('Your session has expired, please sign in again', 'session_expired');
    if (typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) {
      throw E.unauthorized('Your session has expired, please sign in again', 'session_expired');
    }
  }
  return { enabled, check };
}

module.exports = { createJwtVerifier };
