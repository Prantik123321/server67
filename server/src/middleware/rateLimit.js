'use strict';

const { E } = require('../utils/errors');

function clientIp(req) {
  const xff = (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim();
  return xff || req.socket?.remoteAddress || 'unknown';
}

/**
 * Fixed-window in-memory limiter. On serverless platforms the counters are per
 * warm instance, so this is a best-effort abuse brake, not a global quota.
 */
function createRateLimiter({ name, windowMs, max, key = clientIp }) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 20_000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
    const k = `${name}:${key(req)}`;
    let entry = hits.get(k);
    if (!entry || entry.reset <= now) {
      entry = { count: 0, reset: now + windowMs };
      hits.set(k, entry);
    }
    entry.count += 1;
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    if (entry.count > max) {
      const retry = Math.max(1, Math.ceil((entry.reset - now) / 1000));
      res.setHeader('Retry-After', String(retry));
      return next(E.rateLimited(retry));
    }
    next();
  };
}

module.exports = { createRateLimiter, clientIp };
