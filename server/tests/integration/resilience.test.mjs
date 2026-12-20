// FAILURE-MODE tests: database down, auth provider down, rate limiting, misconfiguration.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { setup, postgresAvailable, testEnv } = require('../helpers/harness');
const { createApp } = require('../../src/app');
const { loadConfig } = require('../../src/config');

const available = await postgresAvailable();
const skip = available ? false : 'PostgreSQL is not reachable';

describe('resilience', { skip }, () => {
  test('database down: health is degraded (503) and data routes return database_unavailable; auth provider still works', async () => {
    const h = await setup({ env: { SUPABASE_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:1/none' }, fresh: false });
    try {
      const health = await h.api('GET', '/health');
      assert.equal(health.status, 503);
      assert.equal(health.body.checks.database, 'unavailable');
      const reg = await h.api('POST', '/v1/auth/register', { body: { email: 'x@example.com', password: 'password123', username: 'xuser' } });
      assert.equal(reg.status, 503);
      assert.equal(reg.body.error.code, 'database_unavailable');
      assert.ok(!JSON.stringify(reg.body).includes('127.0.0.1'), 'no connection details leak');
    } finally {
      await h.close();
    }
  });

  test('auth provider down: 502 auth_provider_unavailable on login and on token validation', async () => {
    const h = await setup();
    try {
      const r = await h.api('POST', '/v1/auth/register', { body: { email: 'a@example.com', password: 'password123', username: 'auser' } });
      assert.equal(r.status, 201);
      h.fake.state.down = true;
      const login = await h.api('POST', '/v1/auth/login', { body: { email: 'a@example.com', password: 'password123' } });
      assert.equal(login.status, 502);
      assert.equal(login.body.error.code, 'auth_provider_unavailable');
      const sess = await h.api('GET', '/v1/auth/session', { token: 'unknown-token' });
      assert.equal(sess.status, 502);
      h.fake.state.down = false;
      assert.equal((await h.api('POST', '/v1/auth/login', { body: { email: 'a@example.com', password: 'password123' } })).status, 200, 'recovers when the provider returns');
    } finally {
      await h.close();
    }
  });

  test('rate limiting: 429 with Retry-After on the auth limiter', async () => {
    const h = await setup({ env: { AUTH_RATE_LIMIT_MAX: '3' } });
    try {
      const codes = [];
      let last;
      for (let i = 0; i < 5; i++) {
        last = await h.api('POST', '/v1/auth/login', { body: { email: 'nobody@example.com', password: 'password123' } });
        codes.push(last.status);
      }
      assert.deepEqual(codes, [401, 401, 401, 429, 429]);
      assert.equal(last.body.error.code, 'rate_limited');
      assert.ok(Number(last.headers.get('retry-after')) >= 1);
    } finally {
      await h.close();
    }
  });

  test('misconfiguration: server answers 503 configuration_error naming only the missing variables', async () => {
    const config = loadConfig({ NODE_ENV: 'production' });
    const { app } = createApp({ config });
    const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/health`);
      const body = await res.json();
      assert.equal(res.status, 503);
      assert.equal(body.error.code, 'configuration_error');
      assert.match(body.error.message, /SUPABASE_URL/);
    } finally {
      await new Promise((r) => server.close(r));
    }
    assert.ok(testEnv('http://x').SUPABASE_URL);
  });
});
