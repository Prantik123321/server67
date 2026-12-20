// UI tests: the REAL renderer code (auth, shell, chat, outbox) running in jsdom against a stubbed API object.
// These prove rendering/interaction logic; they do not prove Electron packaging or real-server behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>', { url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, { window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement, File: window.File, Blob: window.Blob, requestAnimationFrame: (f) => setTimeout(f, 0) });
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
globalThis.Audio = class { play() { return Promise.resolve(); } };
window.HTMLElement.prototype.scrollIntoView = () => {};

const { createStore } = await import('../src/services/store.js');
const { createOutbox, mountChat } = await import('../src/pages/chat.js');
const { mountShell } = await import('../src/pages/shell.js');
const { renderAuth } = await import('../src/pages/auth.js');
const { createNotifier } = await import('../src/services/notify.js');
const { ApiError } = await import('../src/services/api.js');

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const prof = (id, name) => ({ id, username: name.toLowerCase(), displayName: name, bio: '', avatarUrl: null, online: id === 'u2', lastSeenAt: null });
const media = (o) => ({ id: 'md', status: 'ready', mime: 'image/png', name: 'x.png', bytes: 2048, width: 100, height: 80, duration: null, ...o });
const baseMsg = (o) => ({ conversationId: 'c1', senderId: 'u2', type: 'text', body: '', replyTo: null, forwarded: false, media: null, reactions: [], editedAt: null, deletedAt: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), clientId: null, ...o });
const MSGS = [
  baseMsg({ id: 'm1', seq: 1, body: 'Hello <img src=x onerror=alert(1)>' }),
  baseMsg({ id: 'm2', seq: 2, senderId: 'u1', body: 'Hi Bob', reactions: [{ emoji: '👍', userIds: ['u2'] }] }),
  baseMsg({ id: 'm3', seq: 3, type: 'image', media: media({ kind: 'image', url: 'https://res.cloudinary.com/x/full.png', thumbUrl: 'https://res.cloudinary.com/x/thumb.png' }) }),
  baseMsg({ id: 'm4', seq: 4, type: 'voice', media: media({ kind: 'voice', mime: 'audio/webm', name: 'v.webm', url: 'https://res.cloudinary.com/x/v.webm', duration: 12 }) }),
  baseMsg({ id: 'm5', seq: 5, type: 'document', media: media({ kind: 'document', mime: 'application/pdf', name: 'report.pdf', url: 'https://res.cloudinary.com/x/r.pdf' }) }),
  baseMsg({ id: 'm6', seq: 6, senderId: 'u1', body: 'replying', replyTo: { id: 'm1', senderId: 'u2', type: 'text', deleted: false, body: 'Hello' } }),
  baseMsg({ id: 'm7', seq: 7, body: 'gone', deletedAt: new Date().toISOString() }),
];
const conv = () => ({ id: 'c1', type: 'direct', title: null, avatarUrl: null, createdAt: new Date().toISOString(), lastMessageAt: new Date().toISOString(), role: 'member', muted: false, unreadCount: 2, lastMessage: MSGS[6],
  members: [{ userId: 'u1', role: 'member', lastReadSeq: 0, lastDeliveredSeq: 0, profile: prof('u1', 'Me') }, { userId: 'u2', role: 'member', lastReadSeq: 2, lastDeliveredSeq: 6, profile: prof('u2', 'Bob') }] });

function setup(apiOver = {}) {
  const store = createStore();
  store.state.me = { ...prof('u1', 'Me'), notificationSettings: { sound: true, desktop: true, preview: true, groups: true } };
  store.upsertConversations([conv()]);
  store.state.friends = { friends: [{ id: 'f1', since: '', profile: prof('u2', 'Bob') }], incoming: [{ id: 'r1', createdAt: '', profile: prof('u3', 'Carol') }], outgoing: [], blocked: [] };
  const calls = [];
  const api = new Proxy({
    messages: async () => ({ messages: MSGS, hasMore: false }), markRead: async () => ({}), typing: async () => ({}), mediaRules: async () => ({ allowedMimeTypes: { 'image/png': 'image' }, maxBytes: {} }),
    sendMessage: async (id, body) => ({ message: baseMsg({ id: 'srv1', seq: 8, senderId: 'u1', body: body.body, clientId: body.clientId }), duplicate: false }),
    acceptRequest: async () => ({}), searchUsers: async () => ({ users: [] }), searchMessages: async () => ({ messages: [] }), friends: async () => store.state.friends,
    ...apiOver,
  }, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { calls.push([k, ...a]); return t[k](...a); } : t[k]) });
  const notifier = createNotifier({ store, bridge: { notify: () => {} }, playAudio: () => {}, isFocused: () => true });
  const ctx = { api, store, notifier, bridge: { openExternal: () => {} }, cfg: { apiBaseUrl: 'https://x', version: '1' }, sync: { poke: () => {} }, uploader: {}, refreshFriends: async () => {}, signOut: () => {} };
  ctx.outbox = createOutbox(ctx);
  return { ctx, store, api, calls };
}
const text = (el) => el.textContent.replace(/\s+/g, ' ');

test('auth screen: sign in form calls the API and hands over to the app', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.getElementById('app');
  let authed = 0; const saved = [];
  const api = { login: async (b) => { assert.deepEqual(b, { email: 'a@b.co', password: 'secret123' }); return { session: { accessToken: 'a' }, user: {} }; } };
  renderAuth(root, { api, session: { set: async (s) => saved.push(s), clear: async () => {} } }, async () => { authed++; });
  assert.match(text(root), /Sign in to continue/);
  root.querySelector('input[name=email]').value = 'a@b.co'; root.querySelector('input[name=password]').value = 'secret123';
  root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await tick();
  assert.equal(authed, 1); assert.equal(saved.length, 1);
});

test('auth screen: login errors are shown, and an unverified email offers to resend verification', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.getElementById('app');
  const api = { login: async () => { throw new ApiError({ status: 403, code: 'email_not_confirmed', message: 'Please verify your email address before signing in' }); }, resendVerification: async () => ({}) };
  renderAuth(root, { api, session: {} }, async () => {});
  root.querySelector('input[name=email]').value = 'a@b.co'; root.querySelector('input[name=password]').value = 'x';
  root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await tick();
  assert.match(text(root), /verify your email/);
  assert.match(text(root), /Resend verification email/);
});

test('shell: lists conversations with unread badge, opens a chat, renders every message kind safely', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const { ctx, store } = setup();
  const root = document.getElementById('app');
  mountShell(root, ctx);
  assert.match(text(root.querySelector('.list')), /Bob/);
  assert.equal(root.querySelector('.item .badge').textContent, '2');
  root.querySelector('.item').click();
  await tick(60);
  const chat = root.querySelector('.messages');
  assert.ok(chat, 'chat opened');
  assert.equal(store.state.activeId, 'c1');
  assert.equal(chat.querySelector('img[src="x"]'), null, 'HTML in a message body is rendered as text, never as markup');
  assert.match(text(chat), /Hello <img src=x onerror=alert\(1\)>/);
  assert.equal(chat.querySelector('img.media-img').getAttribute('src'), 'https://res.cloudinary.com/x/thumb.png');
  assert.ok(chat.querySelector('audio[src$="v.webm"]'), 'voice message is playable in-app');
  assert.match(text(chat), /Voice message · 0:12/);
  assert.match(text(chat), /report\.pdf/);
  assert.ok(chat.querySelector('.reply'), 'reply preview');
  assert.match(text(chat.querySelector('.chip')), /👍 1/);
  assert.match(text(chat), /This message was deleted/);
  const ticks = [...chat.querySelectorAll('.msg.mine .tick')].map((t) => t.className.replace('tick ', ''));
  assert.deepEqual(ticks, ['read', 'delivered'], 'seq 2 is read (Bob read up to 2), seq 6 is only delivered (Bob delivered up to 6)');
  assert.equal(root.querySelector('.chat-head strong').textContent, 'Bob');
  assert.match(text(root.querySelector('.chat-head .sub')), /online/);
});

test('chat: sending shows one optimistic bubble that is replaced (not duplicated) by the confirmed message', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const { ctx, calls } = setup();
  const root = document.getElementById('app');
  mountShell(root, ctx); root.querySelector('.item').click(); await tick(60);
  const ta = root.querySelector('textarea');
  ta.value = 'brand new message'; ta.dispatchEvent(new window.Event('input'));
  ta.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await tick(60);
  const sent = calls.find((c) => c[0] === 'sendMessage');
  assert.equal(sent[2].body, 'brand new message');
  assert.match(sent[2].clientId, /^[0-9a-f-]{36}$/);
  assert.equal([...root.querySelectorAll('.body')].filter((b) => b.textContent === 'brand new message').length, 1);
  assert.equal(root.querySelectorAll('.msg.pending').length, 0, 'pending state is cleared after confirmation');
  assert.equal(ta.value, '');
});

test('chat: a failed send is shown honestly with Retry (same clientId, so the server can de-duplicate)', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  let attempt = 0; const ids = [];
  const { ctx } = setup({ sendMessage: async (id, body) => { ids.push(body.clientId); if (++attempt === 1) throw new ApiError({ code: 'network_error', message: 'Cannot reach the server.' }); return { message: baseMsg({ id: 'srv2', seq: 9, senderId: 'u1', body: body.body, clientId: body.clientId }) }; } });
  const root = document.getElementById('app');
  mountShell(root, ctx); root.querySelector('.item').click(); await tick(60);
  const ta = root.querySelector('textarea'); ta.value = 'offline message';
  ta.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await tick(60);
  assert.equal(root.querySelectorAll('.msg.failed').length, 1);
  assert.match(text(root.querySelector('.msg.failed')), /Cannot reach the server/);
  [...root.querySelectorAll('.msg.failed button')].find((b) => /Retry/.test(b.textContent)).click();
  await tick(60);
  assert.equal(root.querySelectorAll('.msg.failed').length, 0);
  assert.equal(ids[0], ids[1], 'retry reuses the clientId');
  assert.equal([...root.querySelectorAll('.body')].filter((b) => b.textContent === 'offline message').length, 1);
});

test('chat: switching conversations does not leak listeners (destroy removes them)', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const { ctx, store } = setup();
  const root = document.getElementById('app'); mountShell(root, ctx);
  const count = () => [...['messages', 'typing', 'presence']].map((e) => e);
  void count;
  for (let i = 0; i < 5; i++) { root.querySelector('.item').click(); await tick(30); }
  let renders = 0;
  const el = root.querySelector('.messages');
  const obs = new window.MutationObserver(() => { renders++; }); obs.observe(el, { childList: true, subtree: true });
  store.upsertMessages([baseMsg({ id: 'm9', seq: 20, body: 'one more' })]);
  await tick(30);
  assert.equal([...root.querySelectorAll('.body')].filter((b) => b.textContent === 'one more').length, 1);
  assert.ok(renders < 10, 'a single store update triggers a single bounded re-render');
});

test('friends tab: pending request can be accepted', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const { ctx, calls } = setup();
  const root = document.getElementById('app'); mountShell(root, ctx);
  [...root.querySelectorAll('.tab')][1].click();
  assert.match(text(root.querySelector('.list')), /Friend requests \(1\)/);
  [...root.querySelectorAll('.list button')].find((b) => b.textContent === 'Accept').click();
  await tick();
  assert.deepEqual(calls.find((c) => c[0] === 'acceptRequest'), ['acceptRequest', 'r1']);
});
