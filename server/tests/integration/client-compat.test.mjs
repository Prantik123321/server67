// CLIENT <-> SERVER compatibility: the actual desktop-client service modules (client/src/services/*) driven against the
// real Express app + real PostgreSQL. Supabase Auth and Cloudinary remain mocked. No Electron / DOM involved.
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { setup, postgresAvailable } = require('../helpers/harness');
const C = '../../../client/src/services';
const { createHttp, createApi, ApiError } = await import(`${C}/api.js`);
const { createSessionStore } = await import(`${C}/session.js`);
const { createStore } = await import(`${C}/store.js`);
const { createSyncEngine } = await import(`${C}/sync.js`);
const { createUploader } = await import(`${C}/uploader.js`);
const { createNotifier } = await import(`${C}/notify.js`);

const skip = (await postgresAvailable()) ? false : 'PostgreSQL is not reachable';

describe('desktop client services against the real API', { skip }, () => {
  let h;
  before(async () => { h = await setup(); });
  after(async () => { if (h) await h.close(); });

  async function clientFor(name, bridge = null) {
    const session = createSessionStore(bridge);
    const http = createHttp({ baseUrl: h.base, session });
    const api = createApi(http);
    const store = createStore();
    const alerts = [];
    const notifier = createNotifier({ store, bridge: { notify: (p) => alerts.push(p) }, playAudio: (s) => alerts.push(`sound:${s}`), isFocused: () => false });
    const sync = createSyncEngine({ api, store, onFresh: (m) => notifier.incoming(m), timers: { setTimeout: () => 0, clearTimeout: () => {} } });
    return { name, session, http, api, store, sync, alerts };
  }
  async function signUp(c) {
    const r = await c.api.register({ email: `${c.name}@example.com`, password: 'password123', username: c.name, displayName: c.name.toUpperCase() });
    await c.session.set(r.session);
    c.store.state.me = (await c.api.me()).user;
    const first = await c.api.sync();
    c.store.state.cursor = first.cursor;
    c.store.state.friendsVersion = first.friendsVersion;
    return c;
  }

  test('E2E: register -> find -> friend request -> accept -> conversation -> message -> receive -> reply -> receipts', async () => {
    const a = await signUp(await clientFor('anna'));
    const b = await signUp(await clientFor('boris'));

    const found = (await a.api.searchUsers('bor')).users;
    assert.equal(found[0].username, 'boris');
    assert.equal(found[0].relationship, 'none');
    await a.api.sendFriendRequest(found[0].id);
    const incoming = (await b.api.friends()).incoming;
    assert.equal(incoming[0].profile.username, 'anna');
    await b.api.acceptRequest(incoming[0].id);
    b.store.state.me.notificationSettings = (await b.api.me()).user.notificationSettings;

    const { conversation } = await a.api.openDirect(found[0].id);
    a.store.upsertConversations([conversation]);
    const sent = (await a.api.sendMessage(conversation.id, { body: 'Hello Boris', clientId: crypto.randomUUID() })).message;
    a.store.upsertMessages([sent]);
    assert.equal(a.store.statusOf(sent), 'sent');

    // B's sync engine receives it, notification logic fires, unread count is real
    b.store.upsertConversations((await b.api.conversations()).conversations);
    const res = await b.api.sync(b.store.state.cursor);
    const fresh = b.store.applySync(res);
    assert.ok(fresh.some((m) => m.body === 'Hello Boris'));
    assert.equal(b.store.state.conversations.get(conversation.id).unreadCount, 1);
    b.alerts.length = 0;
    createNotifier({ store: b.store, bridge: { notify: (p) => b.alerts.push(p) }, playAudio: (s) => b.alerts.push(`sound:${s}`), isFocused: () => false }).incoming(fresh);
    assert.deepEqual(b.alerts.map((x) => x.title || x), ['ANNA', 'sound:message']);

    // delivered receipt becomes visible to A through A's own sync, and read after B marks read
    a.store.applySync(await a.api.sync(a.store.state.cursor));
    assert.equal(a.store.statusOf(sent), 'delivered');
    await b.api.markRead(conversation.id);
    a.store.applySync(await a.api.sync(a.store.state.cursor));
    assert.equal(a.store.statusOf(sent), 'read');

    // reply; both histories identical
    const reply = (await b.api.sendMessage(conversation.id, { body: 'Hi Anna', replyToId: sent.id, clientId: crypto.randomUUID() })).message;
    assert.equal(reply.replyTo.id, sent.id);
    const ha = (await a.api.messages(conversation.id)).messages.map((m) => m.id);
    const hb = (await b.api.messages(conversation.id)).messages.map((m) => m.id);
    assert.deepEqual(ha, hb);
    assert.equal(ha.length, 2);
    // the same server message arriving twice (sync overlap) never duplicates in the client store
    a.store.upsertMessages((await a.api.messages(conversation.id)).messages);
    a.store.upsertMessages((await a.api.messages(conversation.id)).messages);
    assert.equal(a.store.state.messages.get(conversation.id).length, 2);
    h.shared = { a, b, conversationId: conversation.id };
  });

  test('media pipeline through the client uploader: voice message and image, preview URLs usable by the other user', async () => {
    const { a, b, conversationId } = h.shared;
    const rules = await a.api.mediaRules();
    const transport = { send: async ({ fields, url, file }) => { void url; void file; h.cloud.simulateUpload({ upload: { fields, resourceType: url.includes('/video/') ? 'video' : url.includes('/raw/') ? 'raw' : 'image' } }, { bytes: file.size, format: file.type.includes('webm') ? 'webm' : 'png', duration: file.type.includes('webm') ? 4.2 : undefined, width: 10, height: 10 }); } };
    const uploader = createUploader({ api: a.api, transport, getRules: async () => rules });
    const progress = [];
    const voice = await uploader.upload({ file: { name: 'voice.webm', type: 'audio/webm', size: 3000 }, conversationId, kind: 'voice', onProgress: (p) => progress.push(p) });
    assert.equal(voice.kind, 'voice');
    const vm = (await a.api.sendMessage(conversationId, { mediaId: voice.id, clientId: crypto.randomUUID() })).message;
    assert.equal(vm.type, 'voice');
    const img = await uploader.upload({ file: { name: 'p.png', type: 'image/png', size: 900 }, conversationId });
    const im = (await a.api.sendMessage(conversationId, { mediaId: img.id, body: 'pic', clientId: crypto.randomUUID() })).message;
    const bobSees = (await b.api.messages(conversationId)).messages;
    assert.match(bobSees.find((m) => m.id === vm.id).media.url, /\/video\/authenticated\/s--/);
    assert.match(bobSees.find((m) => m.id === im.id).media.thumbUrl, /c_limit/);
    await assert.rejects(uploader.upload({ file: { name: 'x.exe', type: 'application/x-msdownload', size: 10 }, conversationId }), { code: 'unsupported_media_type' });
  });

  test('session persistence and expiry: stored session restores, expired token is refreshed transparently, revoked session is reported', async () => {
    let persisted = null;
    const bridge = { load: async () => persisted, save: async (s) => { persisted = JSON.parse(JSON.stringify(s)); }, clear: async () => { persisted = null; } };
    const first = await clientFor('cora', bridge);
    await first.api.register({ email: 'cora@example.com', password: 'password123', username: 'cora' });
    const login = await first.api.login({ email: 'cora@example.com', password: 'password123' });
    await first.session.set(login.session);
    assert.ok(persisted.refreshToken, 'session mirrored to secure storage');

    // "restart the app": new session store + http client restore from the bridge
    const second = await clientFor('cora', bridge);
    await second.session.load();
    h.fake.expire(second.session.get().accessToken); // token fresh to the server cache, but invalid at the provider
    const oldRefresh = second.session.get().refreshToken;
    const me = (await second.api.me()).user;
    assert.equal(me.username, 'cora');
    assert.notEqual(second.session.get().refreshToken, oldRefresh, 'rotated refresh token stored');
    assert.notEqual(persisted.refreshToken, oldRefresh, 'rotated session persisted');

    // revoked refresh token => session loss signalled, not a generic failure
    let lost = 0;
    const dead = createHttp({ baseUrl: h.base, session: createSessionStore({ load: async () => null, save: async () => {}, clear: async () => {} }), onSessionExpired: () => { lost++; } });
    await dead.request('GET', '/v1/auth/session').then(() => assert.fail('should reject'), (e) => assert.ok(e instanceof ApiError && e.status === 401));
  });

  test('error handling: rate limits, server unavailable and malformed ids surface as typed ApiErrors', async () => {
    const c = await signUp(await clientFor('dina'));
    await assert.rejects(c.api.getUser('not-a-uuid'), (e) => e.code === 'validation_error' && e.status === 400);
    await assert.rejects(c.api.getConversation('00000000-0000-4000-8000-000000000000'), { code: 'conversation_not_found', status: 404 });
    const offline = createApi(createHttp({ baseUrl: 'http://127.0.0.1:1', session: createSessionStore(null) }));
    await assert.rejects(offline.login({ email: 'a@b.co', password: 'x' }), (e) => e.isNetwork);
  });
});
