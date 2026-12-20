// UNIT tests (no network, no database).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { validate } = require('../../src/utils/validate');
const { loadConfig } = require('../../src/config');
const { createCloudinary } = require('../../src/services/cloudinary');
const { createSupabaseAuth } = require('../../src/services/supabaseAuth');
const { createRateLimiter } = require('../../src/middleware/rateLimit');
const { presence, mediaDto } = require('../../src/models/dto');
const { isDbUnavailable } = require('../../src/utils/errors');
const { buildOpenApi } = require('../../src/utils/openapi');
const { routes } = require('../../src/routes');
const { TYPES } = require('../../src/services/media');

test('validate: strips unknown keys, trims, lowercases email', () => {
  const out = validate({ email: { type: 'email', required: true }, name: { type: 'string', max: 5 } }, { email: ' A@B.co ', name: ' hi ', extra: 1 });
  assert.deepEqual(out, { email: 'a@b.co', name: 'hi' });
});

test('validate: reports every problem with field names', () => {
  assert.throws(
    () => validate({ id: { type: 'uuid', required: true }, n: { type: 'integer', min: 1 }, e: { type: 'enum', values: ['a'] } }, { id: 'nope', n: 0, e: 'z' }),
    (err) => err.status === 400 && err.code === 'validation_error' && err.details.length === 3,
  );
});

test('validate: nested objects, arrays (deduplicated), nullable', () => {
  const spec = { s: { type: 'object', props: { a: { type: 'boolean' } } }, ids: { type: 'array', items: { type: 'uuid' }, max: 2 }, m: { type: 'uuid', nullable: true } };
  const u = '6f1c1d7e-3b1e-4c1c-8f2a-1c2d3e4f5a6b';
  assert.deepEqual(validate(spec, { s: { a: true, zzz: 1 }, ids: [u, u], m: null }), { s: { a: true }, ids: [u], m: null });
  assert.throws(() => validate(spec, { ids: [u, u.replace('6f', '7f'), u.replace('6f', '8f')] }));
});

test('config: missing required variables are reported by NAME only', () => {
  const c = loadConfig({ NODE_ENV: 'production', SUPABASE_URL: 'https://x.supabase.co', CLOUDINARY_API_SECRET: 'super-secret-value' });
  assert.ok(c.errors.includes('SUPABASE_PUBLISHABLE_KEY'));
  assert.ok(c.errors.includes('SUPABASE_DB_URL'));
  assert.ok(c.errors.includes('CLOUDINARY_CLOUD_NAME'));
  assert.ok(!JSON.stringify(c.errors).includes('super-secret-value'));
});

test('config: complete production config has no errors; defaults are sane', () => {
  const c = loadConfig({
    NODE_ENV: 'production', SUPABASE_URL: 'https://x.supabase.co/', SUPABASE_PUBLISHABLE_KEY: 'k', SUPABASE_DB_URL: 'postgres://u:p@h/db',
    CLOUDINARY_CLOUD_NAME: 'c', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's',
  });
  assert.deepEqual(c.errors, []);
  assert.equal(c.supabase.url, 'https://x.supabase.co');
  assert.deepEqual(c.clientOrigins, ['app://nodeshare']);
  assert.equal(c.mediaEnabled, true);
});

test('cloudinary: signature matches the value published in Cloudinary documentation', () => {
  const c = createCloudinary({ cloudinary: { cloudName: 'x', apiKey: 'k', apiSecret: 'abcd' } });
  const sig = c.signParams({ eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop', public_id: 'sample_image', timestamp: 1315060510 });
  assert.equal(sig, 'bfd09f95f331f558cbd1320e67aa8d488770583e');
});

test('cloudinary: upload authorization never contains the API secret', () => {
  const c = createCloudinary({ cloudinary: { cloudName: 'demo', apiKey: 'key1', apiSecret: 'TOP-SECRET' } });
  const a = c.authorizeUpload({ publicId: 'nodeshare/u/1', resourceType: 'image', deliveryType: 'authenticated' });
  assert.ok(!JSON.stringify(a).includes('TOP-SECRET'));
  assert.equal(a.fields.type, 'authenticated');
  assert.match(a.url, /\/demo\/image\/upload$/);
  assert.equal(a.fields.signature, c.signParams({ public_id: 'nodeshare/u/1', timestamp: a.fields.timestamp, type: 'authenticated' }));
});

test('cloudinary: authenticated delivery URLs are signed, public ones are not', () => {
  const c = createCloudinary({ cloudinary: { cloudName: 'demo', apiKey: 'k', apiSecret: 's' } });
  const signed = c.deliveryUrl({ resourceType: 'image', deliveryType: 'authenticated', publicId: 'a/b', version: 7, format: 'png' });
  assert.match(signed, /^https:\/\/res\.cloudinary\.com\/demo\/image\/authenticated\/s--[A-Za-z0-9_-]{8}--\/v7\/a\/b\.png$/);
  const pub = c.deliveryUrl({ resourceType: 'image', deliveryType: 'upload', publicId: 'a/b', version: 7, format: 'png' });
  assert.equal(pub, 'https://res.cloudinary.com/demo/image/upload/v7/a/b.png');
  assert.notEqual(signed, c.deliveryUrl({ resourceType: 'image', deliveryType: 'authenticated', publicId: 'a/c', version: 7, format: 'png' }));
});

test('cloudinary: unconfigured storage reports media_unavailable', () => {
  const c = createCloudinary({ cloudinary: { cloudName: '', apiKey: '', apiSecret: '' } });
  assert.throws(() => c.authorizeUpload({ publicId: 'x', resourceType: 'image', deliveryType: 'upload' }), (e) => e.status === 503 && e.code === 'media_unavailable');
});

test('supabaseAuth: provider errors are mapped to stable API errors (mocked fetch)', async () => {
  const mk = (status, body) => createSupabaseAuth({ supabase: { url: 'http://s', publishableKey: 'k' } }, async () => new Response(JSON.stringify(body), { status }));
  await assert.rejects(mk(400, { error_code: 'invalid_credentials' }).signIn({ email: 'a', password: 'b' }), { status: 401, code: 'invalid_credentials' });
  await assert.rejects(mk(400, { error: 'invalid_grant', error_description: 'Invalid login credentials' }).signIn({}), { code: 'invalid_credentials' });
  await assert.rejects(mk(400, { error_code: 'email_not_confirmed' }).signIn({}), { status: 403, code: 'email_not_confirmed' });
  await assert.rejects(mk(429, { error_code: 'over_request_rate_limit' }).signIn({}), { status: 429 });
  await assert.rejects(mk(500, {}).signIn({}), { status: 502, code: 'auth_provider_error' });
  const down = createSupabaseAuth({ supabase: { url: 'http://s', publishableKey: 'k' } }, async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(down.getUser('t'), { status: 502, code: 'auth_provider_unavailable' });
});

test('rate limiter: blocks after max and exposes Retry-After', () => {
  const lim = createRateLimiter({ name: 't', windowMs: 60000, max: 2, key: () => 'k' });
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; } };
  const results = [];
  for (let i = 0; i < 3; i++) lim({}, res, (e) => results.push(e));
  assert.equal(results[0], undefined);
  assert.equal(results[2].status, 429);
  assert.ok(Number(res.headers['Retry-After']) >= 1);
});

test('presence: privacy settings hide online state and last seen', () => {
  const cfg = { presenceWindowSeconds: 45 };
  const recent = new Date().toISOString();
  const base = { id: 'u1', last_seen_at: recent, show_last_seen: 'everyone', show_online: true };
  assert.deepEqual(presence(base, 'v', new Set(), cfg), { online: true, lastSeenAt: recent });
  assert.equal(presence({ ...base, show_online: false }, 'v', new Set(), cfg).online, null);
  assert.equal(presence({ ...base, show_last_seen: 'nobody' }, 'v', new Set(), cfg).lastSeenAt, null);
  assert.equal(presence({ ...base, show_last_seen: 'friends' }, 'v', new Set(), cfg).lastSeenAt, null);
  assert.equal(presence({ ...base, show_last_seen: 'friends' }, 'v', new Set(['u1']), cfg).lastSeenAt, recent);
  assert.equal(presence({ ...base, last_seen_at: new Date(Date.now() - 120000).toISOString() }, 'v', new Set(), cfg).online, false);
  assert.equal(presence({ ...base, last_seen_at: null }, 'v', new Set(), cfg).online, false);
});

test('mediaDto: pending media exposes no delivery URL', () => {
  const c = createCloudinary({ cloudinary: { cloudName: 'd', apiKey: 'k', apiSecret: 's' } });
  const row = { id: 'i', kind: 'image', purpose: 'message', mime: 'image/png', original_name: 'a.png', declared_bytes: '10', status: 'pending', resource_type: 'image', delivery_type: 'authenticated', public_id: 'p' };
  assert.equal(mediaDto(row, c).url, null);
  assert.match(mediaDto({ ...row, status: 'ready', format: 'png', version: 1 }, c).thumbUrl, /c_limit/);
});

test('db error classification', () => {
  assert.equal(isDbUnavailable({ code: 'ECONNREFUSED' }), true);
  assert.equal(isDbUnavailable({ code: '08006' }), true);
  assert.equal(isDbUnavailable({ code: '23505' }), false);
  assert.equal(isDbUnavailable(new Error('timeout exceeded when trying to connect')), true);
});

test('media: allowed MIME table excludes active content (svg/html/exe)', () => {
  for (const bad of ['image/svg+xml', 'text/html', 'application/x-msdownload', 'application/javascript']) assert.equal(TYPES[bad], undefined);
  assert.equal(TYPES['image/png'].family, 'image');
});

test('route table: unique method+path, every route in OpenAPI, protected routes declare security', () => {
  const ids = routes.map((r) => `${r.method} ${r.path}`);
  assert.equal(new Set(ids).size, ids.length);
  const api = buildOpenApi();
  for (const r of routes) {
    const op = api.paths[r.path.replace(/:(\w+)/g, '{$1}')]?.[r.method];
    assert.ok(op, `missing in OpenAPI: ${r.method} ${r.path}`);
    assert.equal(op.security.length === 0, r.auth === false);
  }
});
