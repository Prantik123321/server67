'use strict';

const { Client } = require('pg');
const { loadConfig } = require('../../src/config');
const { createApp } = require('../../src/app');
const { createDb } = require('../../src/config/db');
const { migrate } = require('../../src/config/migrate');
const { createCloudinary } = require('../../src/services/cloudinary');
const { startFakeSupabase, PUBLISHABLE_KEY } = require('./fakeSupabase');
const { createFakeCloudinaryFetch } = require('./fakeCloudinary');

const ADMIN_URL = process.env.TEST_ADMIN_DB_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/postgres';
const DB_NAME = process.env.TEST_DB_NAME || 'nodeshare_test';
const DB_URL = process.env.TEST_DB_URL || `postgresql://postgres:postgres@127.0.0.1:5432/${DB_NAME}`;

async function postgresAvailable() {
  const c = new Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 2000 });
  try {
    await c.connect();
    await c.end();
    return true;
  } catch {
    return false;
  }
}

async function recreateDatabase() {
  const c = new Client({ connectionString: ADMIN_URL });
  await c.connect();
  await c.query(`drop database if exists ${DB_NAME} with (force)`);
  await c.query(`create database ${DB_NAME}`);
  await c.end();
}

function testEnv(supabaseUrl, extra = {}) {
  return {
    NODE_ENV: 'test',
    SUPABASE_URL: supabaseUrl,
    SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
    SUPABASE_DB_URL: DB_URL,
    CLOUDINARY_CLOUD_NAME: 'demo-cloud',
    CLOUDINARY_API_KEY: '123456',
    CLOUDINARY_API_SECRET: 'test-secret',
    CLIENT_ORIGIN: 'app://nodeshare',
    RATE_LIMIT_MAX: '100000',
    AUTH_RATE_LIMIT_MAX: '100000',
    UPLOAD_RATE_LIMIT_MAX: '100000',
    ...extra,
  };
}

/** Boots the real Express app against a REAL local PostgreSQL (fresh schema from migrations) and MOCKED Supabase Auth / Cloudinary. */
async function setup({ env = {}, fresh = true } = {}) {
  if (fresh) await recreateDatabase();
  const fake = await startFakeSupabase();
  const config = loadConfig(testEnv(fake.url, env));
  const cloud = createFakeCloudinaryFetch();
  const db = createDb(config);
  if (fresh) await migrate(db);
  const { app } = createApp({ config, db, cloudinary: createCloudinary(config, cloud.fetchImpl) });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const hits = new Map();

  async function api(method, path, { token, body, headers = {}, raw } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined || raw ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
    const routeId = res.headers.get('x-route-id');
    if (routeId && res.status < 300) hits.set(routeId, (hits.get(routeId) || 0) + 1);
    return { status: res.status, body: json, headers: res.headers };
  }

  return {
    api, fake, cloud, db, config, base, hits,
    async close() {
      await new Promise((r) => server.close(r));
      await db.close();
      await fake.close();
    },
  };
}

module.exports = { setup, postgresAvailable, testEnv, DB_URL };
