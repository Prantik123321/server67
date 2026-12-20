'use strict';

const { Pool } = require('pg');

function isLocal(url) {
  return /^postgres(ql)?:\/\/[^@]*@?(localhost|127\.0\.0\.1|\[::1\])([:/?]|$)/i.test(url);
}

/** pg >= 8.13 treats sslmode=require as verify-full, which fails on Supabase poolers. Strip it and set `ssl` explicitly. */
function normalizeUrl(url) {
  return url.replace(/([?&])(sslmode|ssl|sslrootcert|sslcert|sslkey|uselibpqcompat)=[^&]*/gi, '$1').replace(/[?&]+$/, '').replace(/\?&/, '?');
}

/** Lazy pg pool (safe for serverless cold starts). `tx` runs fn inside a transaction. */
function createDb(config) {
  let pool = null;
  const get = () => {
    if (!pool) {
      const url = config.databaseUrl;
      const noSsl = isLocal(url) || /sslmode=disable/i.test(url);
      pool = new Pool({
        connectionString: normalizeUrl(url),
        max: config.dbPoolMax,
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 8_000,
        statement_timeout: 15_000,
        ssl: noSsl ? undefined : { rejectUnauthorized: false },
      });
      pool.on('error', (err) => console.error('[db] idle client error:', err.code || err.message));
    }
    return pool;
  };
  return {
    query: (text, params) => get().query(text, params),
    async tx(fn) {
      const client = await get().connect();
      try {
        await client.query('begin');
        const out = await fn({ query: (t, p) => client.query(t, p) });
        await client.query('commit');
        return out;
      } catch (err) {
        try {
          await client.query('rollback');
        } catch {
          /* connection already broken */
        }
        throw err;
      } finally {
        client.release();
      }
    },
    ping: () => get().query('select 1'),
    async close() {
      if (pool) {
        const p = pool;
        pool = null;
        await p.end();
      }
    },
  };
}

module.exports = { createDb };
