// CLIENT unit tests: API client (against a stub HTTP server), store, sync engine, uploader, notifier, formatting.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHttp, createApi, ApiError, describeError } from '../src/services/api.js';
import { createSessionStore } from '../src/services/session.js';
import { createStore } from '../src/services/store.js';
import { createSyncEngine } from '../src/services/sync.js';
import { createUploader, UploadError } from '../src/services/uploader.js';
import { createNotifier } from '../src/services/notify.js';
import * as fmt from '../src/services/format.js';

function stub(handler) {
  return new Promise((resolve) => {
    const calls = [];
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const call = { method: req.method, url: req.url, auth: req.headers.authorization, body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined };
        calls.push(call);
        const out = handler(call, calls.length) || { status: 200, body: {} };
        if (out.hang) return;
        res.writeHead(out.status, { 'Content-Type': 'application/json', ...(out.headers || {}) });
        res.end(out.raw ?? (out.body === undefined ? '' : JSON.stringify(out.body)));
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ calls, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) }));
  });
}
const sess = (extra = {}) => ({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u1' }, ...extra });
async function client(handler, session = sess(), opts = {}) {
  const srv = await stub(handler);
  const store = createSessionStore(null);
  if (session) await store.set(session);
  let expired = 0;
  const h = createHttp({ baseUrl: srv.url, session: store, onSessionExpired: () => { expired++; }, ...opts });
  return { srv, store, api: createApi(h), http: h, expired: () => expired };
}

test('api: sends bearer token, query string and JSON body; parses success', async () => {
  const c = await client(() => ({ status: 200, body: { users: [] } }));
  await c.api.searchUsers('bo b');
  await c.api.sendFriendRequest('x');
  assert.equal(c.srv.calls[0].auth, 'Bearer at1');
  assert.equal(c.srv.calls[0].url, '/v1/users/search?q=bo%20b');
  assert.deepEqual(c.srv.calls[1].body, { userId: 'x' });
  await c.srv.close();
});

test('api: server error envelope becomes ApiError with code, details and request id; 429 exposes retryAfter', async () => {
  const c = await client((call) => (call.url.includes('search')
    ? { status: 400, body: { error: { code: 'validation_error', message: 'Request validation failed', details: [{ field: 'q', message: 'is required' }], requestId: 'r1' } } }
    : { status: 429, headers: { 'Retry-After': '7' }, body: { error: { code: 'rate_limited', message: 'slow' } } }));
  await assert.rejects(c.api.searchUsers('x'), (e) => e instanceof ApiError && e.code === 'validation_error' && e.requestId === 'r1' && describeError(e) === 'q is required');
  await assert.rejects(c.api.friends(), (e) => e.code === 'rate_limited' && e.retryAfter === 7 && /7 seconds/.test(describeError(e)));
  await c.srv.close();
});

test('api: expired access token triggers ONE refresh (single-flight even for parallel calls) and the retry succeeds', async () => {
  let refreshes = 0;
  const c = await client((call) => {
    if (call.url === '/v1/auth/refresh') { refreshes++; return { status: 200, body: { session: sess({ accessToken: 'at2', refreshToken: 'rt2' }) } }; }
    return call.auth === 'Bearer at2' ? { status: 200, body: { ok: true } } : { status: 401, body: { error: { code: 'session_expired', message: 'expired' } } };
  });
  const [a, b] = await Promise.all([c.api.friends(), c.api.conversations()]);
  assert.deepEqual([a.ok, b.ok], [true, true]);
  assert.equal(refreshes, 1);
  assert.equal(c.store.get().accessToken, 'at2', 'rotated session is stored');
  await c.srv.close();
});

test('api: access token close to expiry is refreshed proactively; failed refresh signals session loss', async () => {
  const c = await client((call) => (call.url === '/v1/auth/refresh' ? { status: 401, body: { error: { code: 'session_expired', message: 'x' } } } : { status: 200, body: {} }),
    sess({ expiresAt: Math.floor(Date.now() / 1000) + 10 }));
  await assert.rejects(c.api.friends(), { code: 'session_expired' });
  assert.equal(c.expired(), 1);
  assert.ok(!c.srv.calls.some((x) => x.url === '/v1/friends'), 'no data request is made with a dead session');
  await c.srv.close();
});

test('api: network failure and timeout are reported as retryable network errors, not session loss', async () => {
  const dead = createHttp({ baseUrl: 'http://127.0.0.1:1', session: createSessionStore(null) });
  await assert.rejects(createApi(dead).login({ email: 'a', password: 'b' }), (e) => e.isNetwork && /internet connection/.test(e.message));
  const c = await client(() => ({ hang: true }), sess(), { timeoutMs: 50 });
  await assert.rejects(c.api.friends(), (e) => e.code === 'timeout' && e.isNetwork);
  assert.equal(c.expired(), 0);
  await c.srv.close();
});

test('api: invalid (non-JSON) responses and 503 are handled; GET retries once on 503', async () => {
  const c = await client(() => ({ status: 200, raw: '<html>oops</html>' }));
  await assert.rejects(c.api.friends(), { code: 'invalid_response' });
  await c.srv.close();
  let n = 0;
  const d = await client(() => (++n === 1 ? { status: 503, body: { error: { code: 'database_unavailable', message: 'down' } } } : { status: 200, body: { friends: [] } }));
  assert.deepEqual((await d.api.friends()).friends, []);
  assert.equal(n, 2);
  await d.srv.close();
});

const msg = (o) => ({ id: 'm' + Math.random(), seq: 1, conversationId: 'c1', senderId: 'u2', type: 'text', body: 'hi', clientId: null, ...o });
const conv = (o = {}) => ({ id: 'c1', type: 'direct', title: null, muted: false, unreadCount: 0, createdAt: '2025-01-01T00:00:00Z', lastMessageAt: null, members: [{ userId: 'u1', lastReadSeq: 0, lastDeliveredSeq: 0, profile: { displayName: 'Me' } }, { userId: 'u2', lastReadSeq: 0, lastDeliveredSeq: 0, profile: { displayName: 'Bob' } }], ...o });

test('store: messages are de-duplicated by id, pending messages are replaced by the confirmed one, order follows seq', () => {
  const s = createStore();
  s.state.me = { id: 'u1' };
  s.upsertMessages([{ ...msg({ id: 'local:1', clientId: 'cid1', seq: undefined, senderId: 'u1' }), seq: null, pending: true, localAt: 1 }]);
  const fresh = s.upsertMessages([msg({ id: 'a', seq: 5, senderId: 'u1', clientId: 'cid1' }), msg({ id: 'b', seq: 3 })]);
  assert.equal(fresh.length, 1, 'the pending message was replaced, only b is new');
  const arr = s.state.messages.get('c1');
  assert.deepEqual(arr.map((m) => m.id), ['b', 'a']);
  s.upsertMessages([msg({ id: 'a', seq: 5, senderId: 'u1', body: 'edited' }), msg({ id: 'b', seq: 3 })]);
  assert.equal(s.state.messages.get('c1').length, 2, 'no duplicates after repeated sync overlap');
  assert.equal(s.state.messages.get('c1')[1].body, 'edited');
});

test('store: statusOf derives sent/delivered/read from real receipts only (group = all others)', () => {
  const s = createStore();
  const c = conv({ members: [...conv().members, { userId: 'u3', lastReadSeq: 0, lastDeliveredSeq: 0, profile: { displayName: 'C' } }] });
  s.upsertConversations([c]);
  const m = msg({ senderId: 'u1', seq: 4 });
  assert.equal(s.statusOf(m), 'sent');
  c.members[1].lastDeliveredSeq = 4;
  assert.equal(s.statusOf(m), 'sent', 'delivered to only one of two recipients');
  c.members[2].lastDeliveredSeq = 4;
  assert.equal(s.statusOf(m), 'delivered');
  c.members[1].lastReadSeq = 4; c.members[2].lastReadSeq = 4;
  assert.equal(s.statusOf(m), 'read');
  assert.equal(s.statusOf({ pending: true, failed: true }), 'failed');
  assert.equal(s.statusOf({ pending: true }), 'sending');
});

test('store: applySync updates cursor, removes conversations that vanished, tracks typing/presence, returns only new foreign messages', () => {
  const s = createStore();
  s.state.me = { id: 'u1' };
  s.upsertConversations([conv(), conv({ id: 'c2' })]);
  let friendsChanged = 0;
  s.on('friendsChanged', () => friendsChanged++);
  const first = { cursor: 'T1', conversationIds: ['c1', 'c2'], conversations: [], messages: [], typing: [], presence: [], friendsVersion: 'v1' };
  s.applySync(first);
  const fresh = s.applySync({ ...first, cursor: 'T2', conversationIds: ['c1'], messages: [msg({ id: 'x1' }), msg({ id: 'x2', senderId: 'u1', seq: 2 }), msg({ id: 'x3', type: 'system', seq: 3 })],
    typing: [{ conversationId: 'c1', userId: 'u2' }], presence: [{ userId: 'u2', online: true }], friendsVersion: 'v2' });
  assert.equal(s.state.cursor, 'T2');
  assert.deepEqual(fresh.map((m) => m.id), ['x1']);
  assert.ok(!s.state.conversations.has('c2'));
  assert.ok(s.state.typing.get('c1').has('u2'));
  assert.equal(s.state.presence.get('u2').online, true);
  assert.equal(friendsChanged, 1);
  assert.deepEqual(s.applySync({ ...first, cursor: 'T3', conversationIds: ['c1'], messages: [msg({ id: 'x1' })] }), [], 'overlap re-delivery is not "new"');
});

function fakeTimers() {
  const q = [];
  return { q, setTimeout: (fn, ms) => { q.push({ fn, ms }); return q.length; }, clearTimeout: () => {}, async runNext() { const t = q.shift(); await t.fn(); return q[0]?.ms; } };
}

test('sync engine: backoff grows on failure, resets on success, goes offline/online and triggers reconnect refresh', async () => {
  const store = createStore();
  let mode = 'fail'; let reconnects = 0; let calls = 0;
  const timers = fakeTimers();
  const api = { sync: async () => { calls++; if (mode === 'fail') throw new ApiError({ code: 'network_error', message: 'x' }); return { cursor: 'C' + calls, conversationIds: [], conversations: [], messages: [], typing: [], presence: [], friendsVersion: 'v' }; } };
  const eng = createSyncEngine({ api, store, timers, onReconnect: async () => { reconnects++; }, random: () => 0.5 });
  eng.start();
  assert.equal(await timers.runNext(), 2000);        // start tick -> failure #1 schedules 2s
  assert.equal(store.state.connection, 'offline');
  assert.equal(await timers.runNext(), 4000);
  assert.equal(await timers.runNext(), 8000);
  mode = 'ok';
  assert.equal(await timers.runNext(), 2500);        // recovered: normal foreground interval
  assert.equal(store.state.connection, 'online');
  assert.equal(reconnects, 1);
  assert.equal(eng.failures, 0);
  eng.stop();
});

test('sync engine: never overlaps polls, honours Retry-After, stops on lost session, slows down in background, pauses offline', async () => {
  const store = createStore();
  const timers = fakeTimers();
  let lost = 0; let resolveFirst; let n = 0;
  const api = { sync: () => { n++; if (n === 1) return new Promise((r) => { resolveFirst = r; }); if (n === 2) throw new ApiError({ status: 429, code: 'rate_limited', retryAfter: 20 }); throw new ApiError({ status: 401, code: 'session_expired' }); } };
  let visible = false; let online = true;
  const eng = createSyncEngine({ api, store, timers, onAuthLost: () => { lost++; }, isVisible: () => visible, isOnline: () => online, random: () => 0.5 });
  eng.start();
  const t1 = timers.runNext();
  await Promise.resolve();
  await eng.tick(); // concurrent tick is ignored while a poll is in flight
  assert.equal(n, 1);
  resolveFirst({ cursor: 'c', conversationIds: [], friendsVersion: 'v' });
  assert.equal(await t1, 10000, 'background interval when the window is hidden');
  assert.equal(await timers.runNext(), 20000, 'Retry-After respected');
  online = false;
  assert.equal(await timers.runNext(), 10000);
  assert.equal(store.state.connection, 'offline');
  assert.equal(n, 2, 'no request while offline');
  online = true;
  await timers.runNext();
  assert.equal(lost, 1);
  assert.equal(timers.q.length, 0, 'engine stops polling after session loss');
});

const rules = { allowedMimeTypes: { 'image/png': 'image', 'audio/webm': 'audio', 'application/pdf': 'document' }, maxBytes: { image: 1000, voice: 500, audio: 2000, document: 3000, avatar: 100 } };
const file = (o) => ({ name: 'a.png', type: 'image/png', size: 100, ...o });

test('uploader: validates type/size locally before any network call', async () => {
  const calls = [];
  const up = createUploader({ api: new Proxy({}, { get: (_, k) => (...a) => { calls.push(k); return Promise.reject(new Error('should not be called')); } }), getRules: async () => rules, transport: {} });
  await assert.rejects(up.upload({ file: file({ type: 'application/x-msdownload', name: 'x.exe' }) }), { code: 'unsupported_media_type' });
  await assert.rejects(up.upload({ file: file({ size: 5000 }) }), { code: 'file_too_large' });
  await assert.rejects(up.upload({ file: file({ size: 0 }) }), { code: 'empty_file' });
  await assert.rejects(up.upload({ file: file({ size: 600, type: 'audio/webm' }), kind: 'voice' }), { code: 'file_too_large' });
  await assert.rejects(up.upload({ file: file({ size: 200 }), purpose: 'avatar' }), { code: 'file_too_large' });
  assert.deepEqual(calls, []);
});

test('uploader: authorize -> upload with progress -> complete; interrupted uploads are retried; failures discard the pending media', async () => {
  const log = [];
  const api = {
    authorizeUpload: async (b) => { log.push(['auth', b.mimeType]); return { media: { id: 'mid' }, upload: { url: 'u', fields: { a: 1 }, fileField: 'file' } }; },
    completeUpload: async () => { log.push(['complete']); return { media: { id: 'mid', status: 'ready' } }; },
    deleteMedia: async (id) => { log.push(['delete', id]); },
  };
  let attempts = 0;
  const transport = { send: async ({ onProgress }) => { attempts++; onProgress?.(0.5); if (attempts < 3) throw new UploadError('network_error', 'cut', true); } };
  const up = createUploader({ api, transport, getRules: async () => rules, sleep: async () => {} });
  const progress = [];
  const media = await up.upload({ file: file(), conversationId: 'c', onProgress: (p) => progress.push(p) });
  assert.equal(media.status, 'ready');
  assert.equal(attempts, 3);
  assert.deepEqual(progress, [0.5, 0.5, 0.5]);
  log.length = 0;
  const bad = createUploader({ api, transport: { send: async () => { throw new UploadError('upload_rejected', 'invalid signature', false); } }, getRules: async () => rules, sleep: async () => {} });
  await assert.rejects(bad.upload({ file: file() }), { code: 'upload_rejected' });
  assert.deepEqual(log.at(-1), ['delete', 'mid']);
  const ctrl = new AbortController();
  const cancel = createUploader({ api, transport: { send: async () => { ctrl.abort(); throw new UploadError('aborted', 'x'); } }, getRules: async () => rules });
  log.length = 0;
  await assert.rejects(cancel.upload({ file: file(), signal: ctrl.signal }), { code: 'aborted' });
  assert.deepEqual(log.at(-1), ['delete', 'mid']);
});

test('uploader: completion is retried when storage has not finished yet, but not for permanent errors', async () => {
  let n = 0;
  const api = {
    authorizeUpload: async () => ({ media: { id: 'm' }, upload: { url: 'u', fields: {}, fileField: 'file' } }),
    completeUpload: async () => { if (++n < 3) throw new ApiError({ status: 409, code: 'upload_not_found' }); return { media: { id: 'm' } }; },
    deleteMedia: async () => {},
  };
  const up = createUploader({ api, transport: { send: async () => {} }, getRules: async () => rules, sleep: async () => {} });
  assert.equal((await up.upload({ file: file() })).id, 'm');
  assert.equal(n, 3);
  const perm = createUploader({ api: { ...api, completeUpload: async () => { throw new ApiError({ status: 413, code: 'file_too_large' }); } }, transport: { send: async () => {} }, getRules: async () => rules, sleep: async () => {} });
  await assert.rejects(perm.upload({ file: file() }), { code: 'file_too_large' });
});

test('notifier: respects mute, group setting, sound/desktop/preview settings and the open conversation', () => {
  const store = createStore();
  store.state.me = { id: 'u1', notificationSettings: { desktop: true, sound: true, preview: false, groups: true } };
  store.upsertConversations([conv(), conv({ id: 'g1', type: 'group', title: 'Team' }), conv({ id: 'm1', muted: true })]);
  const sounds = []; const shown = [];
  let focused = false;
  const n = createNotifier({ store, bridge: { notify: (p) => shown.push(p) }, playAudio: (s) => sounds.push(s), isFocused: () => focused });
  n.incoming([msg({ conversationId: 'c1', body: 'secret' })]);
  assert.deepEqual(sounds, ['message']);
  assert.equal(shown[0].body, 'New message', 'preview disabled hides the text');
  assert.equal(shown[0].title, 'Bob');
  n.incoming([msg({ conversationId: 'm1' })]);
  assert.equal(sounds.length, 1, 'muted conversation is silent');
  n.incoming([msg({ conversationId: 'g1' })]);
  assert.equal(sounds.at(-1), 'notification');
  store.state.me.notificationSettings.groups = false;
  n.incoming([msg({ conversationId: 'g1' })]);
  assert.equal(sounds.length, 2);
  focused = true; store.state.activeId = 'c1';
  n.incoming([msg({ conversationId: 'c1' })]);
  assert.equal(sounds.length, 2, 'no alert for the conversation being viewed');
  store.state.me.notificationSettings = { desktop: false, sound: false };
  focused = false;
  assert.deepEqual(n.incoming([msg({ conversationId: 'c1' })]), { sound: false, desktop: 0 });
});

test('format helpers', () => {
  assert.equal(fmt.formatBytes(1536), '2 KB');
  assert.equal(fmt.formatBytes(5 * 1048576), '5.0 MB');
  assert.equal(fmt.formatDuration(75.4), '1:15');
  assert.equal(fmt.initials('ada lovelace'), 'AL');
  assert.equal(fmt.dayLabel(new Date().toISOString()), 'Today');
  assert.equal(fmt.dayLabel(new Date(Date.now() - 86400000).toISOString()), 'Yesterday');
  const now = Date.now();
  assert.equal(fmt.presenceLabel({ online: true }), 'online');
  assert.equal(fmt.presenceLabel({ online: false, lastSeenAt: new Date(now - 5 * 60000).toISOString() }, now), 'last seen 5 min ago');
  assert.equal(fmt.presenceLabel({ online: null, lastSeenAt: null }), '', 'hidden presence shows nothing (never fake)');
  assert.equal(fmt.messagePreview({ type: 'voice', body: '' }), 'Voice message');
  assert.equal(fmt.messagePreview({ type: 'text', body: 'yo', deletedAt: 'x' }), 'Message deleted');
  assert.equal(fmt.conversationTitle(conv(), 'u1'), 'Bob');
});
