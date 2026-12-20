// INTEGRATION + END-TO-END tests: real Express app + REAL PostgreSQL (fresh DB from migrations).
// MOCKED: Supabase Auth (fake GoTrue HTTP server) and Cloudinary Admin API (fake fetch).
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { setup, postgresAvailable } = require('../helpers/harness');
const { routes } = require('../../src/routes');

const available = await postgresAvailable();
const skip = available ? false : 'PostgreSQL is not reachable (set TEST_ADMIN_DB_URL / TEST_DB_URL)';

describe('NodeShare API (real PostgreSQL, mocked Supabase Auth + Cloudinary)', { skip }, () => {
  let h;
  let api;
  const u = {};
  const BAD = 'not-a-uuid';
  const MISSING = '00000000-0000-4000-8000-000000000000';

  before(async () => {
    h = await setup();
    api = h.api;
  });
  after(async () => {
    if (h) await h.close();
  });

  const ok = (r, status = 200) => {
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body;
  };
  const err = (r, status, code) => {
    assert.equal(r.status, status, JSON.stringify(r.body));
    assert.equal(r.body.error.code, code);
    assert.ok(r.body.error.requestId);
  };
  async function register(name) {
    const b = ok(await api('POST', '/v1/auth/register', { body: { email: `${name}@example.com`, password: 'password123', username: name, displayName: name[0].toUpperCase() + name.slice(1) } }), 201);
    return { name, id: b.user.id, token: b.session.accessToken, refresh: b.session.refreshToken };
  }
  async function befriend(a, b) {
    const r = ok(await api('POST', '/v1/friends/requests', { token: a.token, body: { userId: b.id } }), 201);
    ok(await api('POST', `/v1/friends/requests/${r.id}/accept`, { token: b.token }));
  }
  const send = async (from, convId, body, extra = {}) => ok(await api('POST', `/v1/conversations/${convId}/messages`, { token: from.token, body: { body, ...extra } }), 201).message;
  const convOf = async (user, id) => ok(await api('GET', `/v1/conversations/${id}`, { token: user.token })).conversation;

  describe('system', () => {
    test('health reports database ok and OpenAPI is served from the route table', async () => {
      const b = ok(await api('GET', '/health'));
      assert.equal(b.status, 'ok');
      assert.equal(b.checks.database, 'ok');
      const spec = ok(await api('GET', '/openapi.json'));
      assert.equal(spec.openapi, '3.0.3');
      assert.ok(Object.keys(spec.paths).length > 30);
    });
    test('unknown route, invalid JSON, oversized body, CORS allow-list', async () => {
      err(await api('GET', '/v1/nope'), 404, 'route_not_found');
      err(await api('POST', '/v1/auth/login', { raw: '{bad json' }), 400, 'invalid_json');
      err(await api('POST', '/v1/auth/login', { raw: JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(200000) }) }), 413, 'payload_too_large');
      const good = await api('OPTIONS', '/v1/sync', { headers: { Origin: 'app://nodeshare' } });
      assert.equal(good.status, 204);
      assert.equal(good.headers.get('access-control-allow-origin'), 'app://nodeshare');
      const evil = await api('OPTIONS', '/v1/sync', { headers: { Origin: 'https://evil.example' } });
      assert.equal(evil.status, 403);
      assert.equal(evil.headers.get('access-control-allow-origin'), null);
    });
  });

  describe('authentication', () => {
    test('register -> profile is created, session returned, passwords never stored by NodeShare', async () => {
      u.alice = await register('alice');
      const s = ok(await api('GET', '/v1/auth/session', { token: u.alice.token }));
      assert.equal(s.user.username, 'alice');
      assert.equal(s.user.displayName, 'Alice');
      const cols = await h.db.query(`select column_name from information_schema.columns where table_name = 'profiles'`);
      assert.ok(!cols.rows.some((c) => /pass/i.test(c.column_name)));
    });
    test('registration validation and conflicts', async () => {
      err(await api('POST', '/v1/auth/register', { body: { email: 'bad', password: 'password123', username: 'zed' } }), 400, 'validation_error');
      err(await api('POST', '/v1/auth/register', { body: { email: 'z@example.com', password: 'short', username: 'zed' } }), 400, 'validation_error');
      err(await api('POST', '/v1/auth/register', { body: { email: 'z@example.com', password: 'password123', username: 'a b' } }), 400, 'validation_error');
      err(await api('POST', '/v1/auth/register', { body: { email: 'other@example.com', password: 'password123', username: 'ALICE' } }), 409, 'username_taken');
      err(await api('POST', '/v1/auth/register', { body: { email: 'alice@example.com', password: 'password123', username: 'alice2' } }), 409, 'email_taken');
      assert.equal(ok(await api('GET', '/v1/users/username-available?username=alice')).available, false);
      assert.equal(ok(await api('GET', '/v1/users/username-available?username=freename')).available, true);
    });
    test('login, wrong password, unknown user', async () => {
      const b = ok(await api('POST', '/v1/auth/login', { body: { email: 'alice@example.com', password: 'password123' } }));
      assert.ok(b.session.accessToken && b.session.refreshToken);
      assert.equal(b.user.username, 'alice');
      err(await api('POST', '/v1/auth/login', { body: { email: 'alice@example.com', password: 'wrongpass1' } }), 401, 'invalid_credentials');
      err(await api('POST', '/v1/auth/login', { body: { email: 'nobody@example.com', password: 'password123' } }), 401, 'invalid_credentials');
      err(await api('POST', '/v1/auth/login', { body: {} }), 400, 'validation_error');
    });
    test('missing, malformed, garbage and expired tokens are rejected', async () => {
      err(await api('GET', '/v1/auth/session'), 401, 'unauthorized');
      err(await api('GET', '/v1/auth/session', { headers: { Authorization: 'Token abc' } }), 401, 'unauthorized');
      err(await api('GET', '/v1/auth/session', { token: 'garbage' }), 401, 'session_expired');
      const t = await register('tempuser');
      ok(await api('GET', '/v1/auth/session', { token: t.token }));
      // the auth cache may serve a just-validated token for a few seconds; a fresh token proves the provider path
      const fresh = ok(await api('POST', '/v1/auth/login', { body: { email: 'tempuser@example.com', password: 'password123' } })).session.accessToken;
      h.fake.expire(fresh);
      err(await api('GET', '/v1/auth/session', { token: fresh }), 401, 'session_expired');
    });
    test('refresh rotates the session; invalid refresh token is rejected', async () => {
      const b = ok(await api('POST', '/v1/auth/refresh', { body: { refreshToken: u.alice.refresh } }));
      assert.ok(b.session.accessToken);
      err(await api('POST', '/v1/auth/refresh', { body: { refreshToken: u.alice.refresh } }), 401, 'session_expired');
      err(await api('POST', '/v1/auth/refresh', { body: {} }), 400, 'validation_error');
      u.alice.token = b.session.accessToken;
    });
    test('logout revokes the token', async () => {
      const t = ok(await api('POST', '/v1/auth/login', { body: { email: 'tempuser@example.com', password: 'password123' } })).session.accessToken;
      ok(await api('GET', '/v1/auth/session', { token: t }));
      ok(await api('POST', '/v1/auth/logout', { token: t }));
      err(await api('GET', '/v1/auth/session', { token: t }), 401, 'session_expired');
    });
    test('password reset and resend never reveal whether an account exists', async () => {
      assert.equal((await api('POST', '/v1/auth/password-reset', { body: { email: 'alice@example.com' } })).status, 202);
      assert.equal((await api('POST', '/v1/auth/password-reset', { body: { email: 'ghost@example.com' } })).status, 202);
      assert.ok(h.fake.state.recoveries.includes('alice@example.com'));
      assert.equal((await api('POST', '/v1/auth/resend-verification', { body: { email: 'alice@example.com' } })).status, 202);
      err(await api('POST', '/v1/auth/password-reset', { body: { email: 'nope' } }), 400, 'validation_error');
    });
    test('password reset completes: hosted page is served with a strict CSP and password-update sets the new password', async () => {
      const page = await fetch(`${h.base}/reset-password`);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-security-policy'), /script-src 'nonce-/);
      assert.match(await page.text(), /password-update/);
      const t = ok(await api('POST', '/v1/auth/login', { body: { email: 'alice@example.com', password: 'password123' } })).session.accessToken;
      err(await api('POST', '/v1/auth/password-update', { body: { accessToken: t, password: 'short' } }), 400, 'validation_error');
      ok(await api('POST', '/v1/auth/password-update', { body: { accessToken: t, password: 'newpassword456' } }));
      err(await api('POST', '/v1/auth/login', { body: { email: 'alice@example.com', password: 'password123' } }), 401, 'invalid_credentials');
      ok(await api('POST', '/v1/auth/login', { body: { email: 'alice@example.com', password: 'newpassword456' } }));
      err(await api('POST', '/v1/auth/password-update', { body: { accessToken: 'garbage', password: 'newpassword456' } }), 401, 'session_expired');
    });
    test('email verification flow when the provider requires confirmation', async () => {
      h.fake.state.confirmEmail = true;
      const r = ok(await api('POST', '/v1/auth/register', { body: { email: 'verify@example.com', password: 'password123', username: 'verifyme' } }), 201);
      assert.equal(r.emailVerificationRequired, true);
      assert.equal(r.session, null);
      err(await api('POST', '/v1/auth/login', { body: { email: 'verify@example.com', password: 'password123' } }), 403, 'email_not_confirmed');
      // duplicate sign-up is indistinguishable from a fresh one and creates no profile
      const dup = ok(await api('POST', '/v1/auth/register', { body: { email: 'verify@example.com', password: 'password123', username: 'verifyme2' } }), 201);
      assert.equal(dup.user.id, null);
      assert.equal((await h.db.query(`select 1 from profiles where username = 'verifyme2'`)).rowCount, 0);
      h.fake.confirm('verify@example.com');
      const l = ok(await api('POST', '/v1/auth/login', { body: { email: 'verify@example.com', password: 'password123' } }));
      assert.equal(l.user.username, 'verifyme');
      h.fake.state.confirmEmail = false;
    });
    test('every protected route rejects requests without a token; ids are validated; (route matrix)', async () => {
      for (const r of routes.filter((x) => x.auth !== false)) {
        const path = r.path.replace(/:(\w+)/g, (_, n) => (n === 'emoji' ? '%F0%9F%91%8D' : MISSING));
        const res = await api(r.method.toUpperCase(), path);
        assert.equal(res.status, 401, `${r.method} ${r.path} must require auth`);
      }
      for (const r of routes.filter((x) => x.auth !== false && /:\w*[iI]d\b/.test(x.path))) {
        const path = r.path.replace(/:(\w+)/g, (_, n) => (n === 'emoji' ? 'x' : BAD));
        const res = await api(r.method.toUpperCase(), path, { token: u.alice.token, ...(r.body ? { body: {} } : {}) });
        assert.equal(res.status, 400, `${r.method} ${r.path} must validate ids (got ${res.status})`);
        assert.equal(res.body.error.code, 'validation_error');
      }
    });
  });

  describe('users', () => {
    test('create the remaining test users', async () => {
      for (const n of ['bob', 'carol', 'dave', 'erin']) u[n] = await register(n);
    });
    test('get and update my profile, privacy and notification settings', async () => {
      assert.equal(ok(await api('GET', '/v1/users/me', { token: u.alice.token })).user.email, 'alice@example.com');
      const b = ok(await api('PATCH', '/v1/users/me', { token: u.alice.token, body: { displayName: 'Alice A.', bio: 'Hello there', notificationSettings: { sound: false } } }));
      assert.equal(b.user.displayName, 'Alice A.');
      assert.equal(b.user.bio, 'Hello there');
      assert.deepEqual(b.user.notificationSettings, { desktop: true, sound: false, preview: true, groups: true });
      err(await api('PATCH', '/v1/users/me', { token: u.alice.token, body: {} }), 400, 'empty_update');
      err(await api('PATCH', '/v1/users/me', { token: u.alice.token, body: { username: 'bob' } }), 409, 'username_taken');
      err(await api('PATCH', '/v1/users/me', { token: u.alice.token, body: { bio: 'x'.repeat(281) } }), 400, 'validation_error');
      err(await api('PATCH', '/v1/users/me', { token: u.alice.token, body: { avatarMediaId: MISSING } }), 404, 'media_not_found');
    });
    test('search excludes me, requires 2+ chars, reports relationship; LIKE wildcards are escaped', async () => {
      const b = ok(await api('GET', '/v1/users/search?q=bo', { token: u.alice.token }));
      assert.deepEqual(b.users.map((x) => x.username), ['bob']);
      assert.equal(b.users[0].relationship, 'none');
      assert.equal(ok(await api('GET', '/v1/users/search?q=alice', { token: u.alice.token })).users.length, 0);
      assert.equal(ok(await api('GET', '/v1/users/search?q=%25%25', { token: u.alice.token })).users.length, 0);
      err(await api('GET', '/v1/users/search?q=a', { token: u.alice.token }), 400, 'validation_error');
    });
    test('get another user; missing user is 404', async () => {
      assert.equal(ok(await api('GET', `/v1/users/${u.bob.id}`, { token: u.alice.token })).user.username, 'bob');
      err(await api('GET', `/v1/users/${MISSING}`, { token: u.alice.token }), 404, 'user_not_found');
    });
  });

  describe('friends and blocking', () => {
    test('request -> duplicate/self rejected -> incoming list -> accept', async () => {
      const r = ok(await api('POST', '/v1/friends/requests', { token: u.alice.token, body: { userId: u.bob.id } }), 201);
      assert.equal(r.status, 'pending');
      err(await api('POST', '/v1/friends/requests', { token: u.alice.token, body: { userId: u.bob.id } }), 409, 'request_exists');
      err(await api('POST', '/v1/friends/requests', { token: u.alice.token, body: { userId: u.alice.id } }), 400, 'invalid_target');
      err(await api('POST', '/v1/friends/requests', { token: u.alice.token, body: { userId: MISSING } }), 404, 'user_not_found');
      assert.equal(ok(await api('GET', '/v1/users/search?q=alice', { token: u.bob.token })).users[0].relationship, 'request_received');
      const list = ok(await api('GET', '/v1/friends', { token: u.bob.token }));
      assert.equal(list.incoming.length, 1);
      assert.equal(list.incoming[0].profile.username, 'alice');
      err(await api('POST', `/v1/friends/requests/${r.id}/accept`, { token: u.alice.token }), 404, 'request_not_found'); // requester cannot accept
      err(await api('POST', `/v1/friends/requests/${r.id}/accept`, { token: u.carol.token }), 404, 'request_not_found');
      ok(await api('POST', `/v1/friends/requests/${r.id}/accept`, { token: u.bob.token }));
      assert.equal(ok(await api('GET', '/v1/friends', { token: u.alice.token })).friends[0].profile.username, 'bob');
      err(await api('POST', '/v1/friends/requests', { token: u.bob.token, body: { userId: u.alice.id } }), 409, 'already_friends');
    });
    test('reject, cancel, and mutual requests auto-accept', async () => {
      const r1 = ok(await api('POST', '/v1/friends/requests', { token: u.carol.token, body: { userId: u.dave.id } }), 201);
      ok(await api('POST', `/v1/friends/requests/${r1.id}/reject`, { token: u.dave.token }));
      err(await api('POST', `/v1/friends/requests/${r1.id}/reject`, { token: u.dave.token }), 404, 'request_not_found');
      const r2 = ok(await api('POST', '/v1/friends/requests', { token: u.carol.token, body: { userId: u.dave.id } }), 201);
      err(await api('DELETE', `/v1/friends/requests/${r2.id}`, { token: u.dave.token }), 404, 'request_not_found'); // only the requester can cancel
      assert.equal(ok(await api('GET', '/v1/friends', { token: u.carol.token })).outgoing.length, 1);
      ok(await api('DELETE', `/v1/friends/requests/${r2.id}`, { token: u.carol.token }));
      ok(await api('POST', '/v1/friends/requests', { token: u.carol.token, body: { userId: u.erin.id } }), 201);
      const auto = ok(await api('POST', '/v1/friends/requests', { token: u.erin.token, body: { userId: u.carol.id } }), 201);
      assert.equal(auto.autoAccepted, true);
      ok(await api('DELETE', `/v1/friends/${u.erin.id}`, { token: u.carol.token }));
      err(await api('DELETE', `/v1/friends/${u.erin.id}`, { token: u.carol.token }), 404, 'not_friends');
    });
    test('direct conversation requires friendship', async () => {
      err(await api('POST', '/v1/conversations/direct', { token: u.alice.token, body: { userId: u.dave.id } }), 403, 'not_friends');
    });
    test('blocking removes the friendship, hides the blocker, and blocks requests; unblock works', async () => {
      await befriend(u.alice, u.dave);
      ok(await api('POST', '/v1/blocks', { token: u.alice.token, body: { userId: u.dave.id } }));
      ok(await api('POST', '/v1/blocks', { token: u.alice.token, body: { userId: u.dave.id } })); // idempotent
      assert.equal(ok(await api('GET', '/v1/friends', { token: u.alice.token })).blocked[0].profile.username, 'dave');
      assert.equal(ok(await api('GET', '/v1/friends', { token: u.alice.token })).friends.filter((f) => f.profile.username === 'dave').length, 0);
      assert.equal(ok(await api('GET', '/v1/users/search?q=alice', { token: u.dave.token })).users.length, 0);
      err(await api('GET', `/v1/users/${u.alice.id}`, { token: u.dave.token }), 404, 'user_not_found');
      err(await api('POST', '/v1/friends/requests', { token: u.dave.token, body: { userId: u.alice.id } }), 404, 'user_not_found');
      err(await api('POST', '/v1/friends/requests', { token: u.alice.token, body: { userId: u.dave.id } }), 409, 'user_blocked');
      err(await api('POST', '/v1/blocks', { token: u.alice.token, body: { userId: u.alice.id } }), 400, 'invalid_target');
      ok(await api('DELETE', `/v1/blocks/${u.dave.id}`, { token: u.alice.token }));
      err(await api('DELETE', `/v1/blocks/${u.dave.id}`, { token: u.alice.token }), 404, 'not_blocked');
    });
  });

  describe('private messaging', () => {
    let conv;
    let m1;
    test('open conversation (idempotent), send, deduplicate by clientId', async () => {
      conv = ok(await api('POST', '/v1/conversations/direct', { token: u.alice.token, body: { userId: u.bob.id } })).conversation;
      const again = ok(await api('POST', '/v1/conversations/direct', { token: u.bob.token, body: { userId: u.alice.id } })).conversation;
      assert.equal(again.id, conv.id);
      assert.equal(conv.members.length, 2);
      u.cursorBob = ok(await api('GET', '/v1/sync', { token: u.bob.token })).cursor;
      const first = ok(await api('POST', `/v1/conversations/${conv.id}/messages`, { token: u.alice.token, body: { body: 'Hello Bob', clientId: 'client-id-0001' } }), 201);
      m1 = first.message;
      assert.equal(m1.body, 'Hello Bob');
      assert.equal(m1.senderId, u.alice.id);
      const dup = ok(await api('POST', `/v1/conversations/${conv.id}/messages`, { token: u.alice.token, body: { body: 'Hello Bob', clientId: 'client-id-0001' } }));
      assert.equal(dup.duplicate, true);
      assert.equal(dup.message.id, m1.id);
      assert.equal((await h.db.query('select count(*)::int n from messages where conversation_id = $1', [conv.id])).rows[0].n, 1);
      err(await api('POST', `/v1/conversations/${conv.id}/messages`, { token: u.alice.token, body: { body: '   ' } }), 400, 'validation_error');
      err(await api('POST', `/v1/conversations/${conv.id}/messages`, { token: u.alice.token, body: { body: 'x'.repeat(4001) } }), 400, 'validation_error');
    });
    test('sync delivers the message to Bob with unread count, then delivered/read receipts reach Alice', async () => {
      let a = await convOf(u.alice, conv.id);
      assert.equal(a.members.find((m) => m.userId === u.bob.id).lastDeliveredSeq, 0, 'not delivered before Bob is online');
      const s = ok(await api('GET', `/v1/sync?since=${encodeURIComponent(u.cursorBob)}`, { token: u.bob.token }));
      assert.ok(s.messages.some((m) => m.id === m1.id));
      const sc = s.conversations.find((c) => c.id === conv.id);
      assert.equal(sc.unreadCount, 1);
      assert.equal(sc.lastMessage.body, 'Hello Bob');
      a = await convOf(u.alice, conv.id);
      assert.equal(a.members.find((m) => m.userId === u.bob.id).lastDeliveredSeq, m1.seq, 'delivered after Bob synced');
      assert.equal(a.members.find((m) => m.userId === u.bob.id).lastReadSeq, 0, 'not read yet');
      ok(await api('POST', `/v1/conversations/${conv.id}/read`, { token: u.bob.token, body: {} }));
      a = await convOf(u.alice, conv.id);
      assert.equal(a.members.find((m) => m.userId === u.bob.id).lastReadSeq, m1.seq, 'read receipt');
      assert.equal((await convOf(u.bob, conv.id)).unreadCount, 0);
      const sa = ok(await api('GET', `/v1/sync?since=${encodeURIComponent(s.cursor)}`, { token: u.alice.token }));
      assert.ok(sa.conversations.some((c) => c.id === conv.id), 'Alice learns about receipts through sync');
    });
    test('Bob replies; both see identical history; reply preview is hydrated', async () => {
      const r = await send(u.bob, conv.id, 'Hi Alice!', { replyToId: m1.id });
      assert.equal(r.replyTo.id, m1.id);
      assert.equal(r.replyTo.body, 'Hello Bob');
      const ha = ok(await api('GET', `/v1/conversations/${conv.id}/messages`, { token: u.alice.token }));
      const hb = ok(await api('GET', `/v1/conversations/${conv.id}/messages`, { token: u.bob.token }));
      assert.deepEqual(ha.messages.map((m) => m.body), ['Hello Bob', 'Hi Alice!']);
      assert.deepEqual(ha.messages.map((m) => m.id), hb.messages.map((m) => m.id));
      err(await api('POST', `/v1/conversations/${conv.id}/messages`, { token: u.bob.token, body: { body: 'x', replyToId: MISSING } }), 400, 'invalid_reply');
    });
    test('pagination with before/limit', async () => {
      for (let i = 0; i < 4; i++) await send(u.alice, conv.id, `bulk ${i}`);
      const p1 = ok(await api('GET', `/v1/conversations/${conv.id}/messages?limit=3`, { token: u.alice.token }));
      assert.equal(p1.messages.length, 3);
      assert.equal(p1.hasMore, true);
      assert.deepEqual(p1.messages.map((m) => m.body), ['bulk 1', 'bulk 2', 'bulk 3']);
      const p2 = ok(await api('GET', `/v1/conversations/${conv.id}/messages?limit=3&before=${p1.messages[0].seq}`, { token: u.alice.token }));
      assert.deepEqual(p2.messages.map((m) => m.body).slice(-2), ['Hi Alice!', 'bulk 0']);
      assert.ok(p2.messages.every((m) => m.seq < p1.messages[0].seq), 'pages do not overlap');
      const all = ok(await api('GET', `/v1/conversations/${conv.id}/messages?limit=100`, { token: u.alice.token }));
      assert.equal(all.hasMore, false);
      assert.equal(new Set(all.messages.map((m) => m.id)).size, all.messages.length, 'no duplicate messages');
      err(await api('GET', `/v1/conversations/${conv.id}/messages?limit=1000`, { token: u.alice.token }), 400, 'validation_error');
    });
    test('reactions: add (idempotent), aggregate, remove', async () => {
      const a = ok(await api('PUT', `/v1/messages/${m1.id}/reactions`, { token: u.bob.token, body: { emoji: '👍' } })).message;
      ok(await api('PUT', `/v1/messages/${m1.id}/reactions`, { token: u.bob.token, body: { emoji: '👍' } }));
      const b = ok(await api('PUT', `/v1/messages/${m1.id}/reactions`, { token: u.alice.token, body: { emoji: '👍' } })).message;
      assert.deepEqual(a.reactions, [{ emoji: '👍', userIds: [u.bob.id] }]);
      assert.deepEqual(b.reactions[0].userIds.sort(), [u.alice.id, u.bob.id].sort());
      const c = ok(await api('DELETE', `/v1/messages/${m1.id}/reactions/${encodeURIComponent('👍')}`, { token: u.bob.token })).message;
      assert.deepEqual(c.reactions[0].userIds, [u.alice.id]);
      err(await api('DELETE', `/v1/messages/${m1.id}/reactions/${encodeURIComponent('🔥')}`, { token: u.bob.token }), 404, 'reaction_not_found');
    });
    test('edit: only the sender, only text, marks edited; others see it via sync', async () => {
      const cur = ok(await api('GET', '/v1/sync', { token: u.bob.token })).cursor;
      const e = ok(await api('PATCH', `/v1/messages/${m1.id}`, { token: u.alice.token, body: { body: 'Hello Bob (edited)' } })).message;
      assert.equal(e.body, 'Hello Bob (edited)');
      assert.ok(e.editedAt);
      err(await api('PATCH', `/v1/messages/${m1.id}`, { token: u.bob.token, body: { body: 'hijack' } }), 403, 'not_sender');
      err(await api('PATCH', `/v1/messages/${m1.id}`, { token: u.carol.token, body: { body: 'hijack' } }), 404, 'message_not_found');
      err(await api('PATCH', `/v1/messages/${MISSING}`, { token: u.alice.token, body: { body: 'x' } }), 404, 'message_not_found');
      const s = ok(await api('GET', `/v1/sync?since=${encodeURIComponent(cur)}`, { token: u.bob.token }));
      assert.equal(s.messages.find((m) => m.id === m1.id).body, 'Hello Bob (edited)');
      await h.db.query(`update messages set created_at = now() - interval '3 hours' where id = $1`, [m1.id]);
      err(await api('PATCH', `/v1/messages/${m1.id}`, { token: u.alice.token, body: { body: 'too late' } }), 403, 'edit_window_expired');
    });
    test('typing indicator is visible to the other participant only while fresh', async () => {
      ok(await api('POST', `/v1/conversations/${conv.id}/typing`, { token: u.alice.token }));
      const s = ok(await api('GET', '/v1/sync', { token: u.bob.token }));
      assert.deepEqual(s.typing, [{ conversationId: conv.id, userId: u.alice.id }]);
      assert.deepEqual(ok(await api('GET', '/v1/sync', { token: u.alice.token })).typing, [], 'own typing is not echoed');
      err(await api('POST', `/v1/conversations/${conv.id}/typing`, { token: u.carol.token }), 404, 'conversation_not_found');
    });
    test('message search, delete for me, unsend for everyone', async () => {
      const found = ok(await api('GET', '/v1/messages/search?q=bulk', { token: u.alice.token })).messages;
      assert.equal(found.length, 4);
      assert.equal(ok(await api('GET', '/v1/messages/search?q=bulk', { token: u.carol.token })).messages.length, 0, 'search never crosses conversation boundaries');
      assert.equal(ok(await api('GET', `/v1/messages/search?q=bulk&conversationId=${conv.id}`, { token: u.bob.token })).messages.length, 4);
      assert.equal(ok(await api('GET', '/v1/messages/search?q=%25%25', { token: u.alice.token })).messages.length, 0);
      const target = found[0];
      ok(await api('DELETE', `/v1/messages/${target.id}?scope=me`, { token: u.bob.token }));
      const bobView = ok(await api('GET', `/v1/conversations/${conv.id}/messages?limit=100`, { token: u.bob.token }));
      assert.ok(!bobView.messages.some((m) => m.id === target.id));
      assert.ok(ok(await api('GET', `/v1/conversations/${conv.id}/messages?limit=100`, { token: u.alice.token })).messages.some((m) => m.id === target.id));
      err(await api('DELETE', `/v1/messages/${found[1].id}?scope=everyone`, { token: u.bob.token }), 403, 'not_sender');
      const del = ok(await api('DELETE', `/v1/messages/${found[1].id}?scope=everyone`, { token: u.alice.token }));
      assert.ok(del.deletedAt);
      const view = ok(await api('GET', `/v1/conversations/${conv.id}/messages?limit=100`, { token: u.bob.token })).messages.find((m) => m.id === found[1].id);
      assert.equal(view.body, '');
      assert.ok(view.deletedAt);
      err(await api('PATCH', `/v1/messages/${found[1].id}`, { token: u.alice.token, body: { body: 'revive' } }), 409, 'message_deleted');
      err(await api('PUT', `/v1/messages/${found[1].id}/reactions`, { token: u.bob.token, body: { emoji: '👍' } }), 409, 'message_deleted');
      assert.equal(ok(await api('GET', '/v1/messages/search?q=bulk', { token: u.alice.token })).messages.length, 3, 'deleted text is no longer searchable');
    });
    test('authorization: outsiders cannot read, send, react, search or mark read', async () => {
      err(await api('GET', `/v1/conversations/${conv.id}`, { token: u.carol.token }), 404, 'conversation_not_found');
      err(await api('GET', `/v1/conversations/${conv.id}/messages`, { token: u.carol.token }), 404, 'conversation_not_found');
      err(await api('POST', `/v1/conversations/${conv.id}/messages`, { token: u.carol.token, body: { body: 'intrude' } }), 404, 'conversation_not_found');
      err(await api('POST', `/v1/conversations/${conv.id}/read`, { token: u.carol.token, body: {} }), 404, 'conversation_not_found');
      err(await api('PUT', `/v1/messages/${m1.id}/reactions`, { token: u.carol.token, body: { emoji: '👍' } }), 404, 'message_not_found');
      err(await api('POST', `/v1/messages/${m1.id}/forward`, { token: u.carol.token, body: { conversationIds: [conv.id] } }), 404, 'message_not_found');
      err(await api('GET', `/v1/conversations/${MISSING}`, { token: u.alice.token }), 404, 'conversation_not_found');
      assert.equal(ok(await api('GET', '/v1/conversations', { token: u.carol.token })).conversations.length, 0);
    });
    test('unfriending or blocking stops new messages but keeps history', async () => {
      await befriend(u.alice, u.dave);
      const dm = ok(await api('POST', '/v1/conversations/direct', { token: u.alice.token, body: { userId: u.dave.id } })).conversation;
      await send(u.dave, dm.id, 'before block');
      ok(await api('POST', '/v1/blocks', { token: u.alice.token, body: { userId: u.dave.id } }));
      err(await api('POST', `/v1/conversations/${dm.id}/messages`, { token: u.dave.token, body: { body: 'after block' } }), 403, 'blocked');
      err(await api('POST', `/v1/conversations/${dm.id}/messages`, { token: u.alice.token, body: { body: 'blocked them' } }), 403, 'blocked');
      err(await api('POST', '/v1/conversations/direct', { token: u.dave.token, body: { userId: u.alice.id } }), 404, 'user_not_found');
      ok(await api('DELETE', `/v1/blocks/${u.dave.id}`, { token: u.alice.token }));
      err(await api('POST', `/v1/conversations/${dm.id}/messages`, { token: u.dave.token, body: { body: 'not friends' } }), 403, 'not_friends');
      assert.equal(ok(await api('GET', `/v1/conversations/${dm.id}/messages`, { token: u.dave.token })).messages.length, 1);
    });
    test('conversation list: unread counts, last message, mute setting', async () => {
      const list = ok(await api('GET', '/v1/conversations', { token: u.bob.token })).conversations;
      const c = list.find((x) => x.id === conv.id);
      assert.ok(c.unreadCount >= 3);
      assert.equal(c.members.length, 2);
      ok(await api('PATCH', `/v1/conversations/${conv.id}/settings`, { token: u.bob.token, body: { muted: true } }));
      assert.equal((await convOf(u.bob, conv.id)).muted, true);
      err(await api('PATCH', `/v1/conversations/${conv.id}/settings`, { token: u.bob.token, body: {} }), 400, 'validation_error');
    });
    u.dm = () => conv;
    u.m1 = () => m1;
  });

  describe('groups', () => {
    let g;
    test('create group: only friends can be added; creator is admin; system message recorded', async () => {
      await befriend(u.alice, u.carol);
      err(await api('POST', '/v1/conversations/group', { token: u.alice.token, body: { title: 'Bad', memberIds: [u.erin.id] } }), 403, 'cannot_add_user');
      err(await api('POST', '/v1/conversations/group', { token: u.alice.token, body: { title: '', memberIds: [] } }), 400, 'validation_error');
      g = ok(await api('POST', '/v1/conversations/group', { token: u.alice.token, body: { title: 'Team', memberIds: [u.bob.id, u.carol.id] } }), 201).conversation;
      assert.equal(g.members.length, 3);
      assert.equal(g.members.find((m) => m.userId === u.alice.id).role, 'admin');
      assert.match(g.lastMessage.body, /created the group/);
      assert.equal(g.lastMessage.type, 'system');
    });
    test('group messages, replies, reactions and notifications for members', async () => {
      const gm = await send(u.bob, g.id, 'hello team');
      const rep = await send(u.carol, g.id, 'welcome', { replyToId: gm.id });
      assert.equal(rep.replyTo.id, gm.id);
      const rx = ok(await api('PUT', `/v1/messages/${gm.id}/reactions`, { token: u.carol.token, body: { emoji: '🎉' } })).message;
      assert.equal(rx.reactions[0].emoji, '🎉');
      assert.equal((await convOf(u.alice, g.id)).unreadCount, 2);
      ok(await api('POST', `/v1/conversations/${g.id}/read`, { token: u.alice.token, body: {} }));
      assert.equal((await convOf(u.alice, g.id)).unreadCount, 0);
      u.gm = gm;
    });
    test('forward a direct message into the group', async () => {
      const f = ok(await api('POST', `/v1/messages/${u.m1().id}/forward`, { token: u.alice.token, body: { conversationIds: [g.id] } }), 201).messages;
      assert.equal(f.length, 1);
      assert.equal(f[0].forwarded, true);
      assert.equal(f[0].conversationId, g.id);
      err(await api('POST', `/v1/messages/${u.m1().id}/forward`, { token: u.alice.token, body: { conversationIds: [MISSING] } }), 404, 'conversation_not_found');
      err(await api('POST', `/v1/messages/${u.m1().id}/forward`, { token: u.alice.token, body: { conversationIds: [] } }), 400, 'validation_error');
    });
    test('admin rules: rename, add (new member sees no old history), promote, demote, last admin', async () => {
      err(await api('PATCH', `/v1/conversations/${g.id}`, { token: u.bob.token, body: { title: 'Hacked' } }), 403, 'not_admin');
      const r = ok(await api('PATCH', `/v1/conversations/${g.id}`, { token: u.alice.token, body: { title: 'Team Rocket' } })).conversation;
      assert.equal(r.title, 'Team Rocket');
      assert.match(r.lastMessage.body, /renamed the group/);
      err(await api('POST', `/v1/conversations/${g.id}/members`, { token: u.bob.token, body: { userId: u.dave.id } }), 403, 'not_admin');
      await befriend(u.alice, u.erin);
      ok(await api('POST', `/v1/conversations/${g.id}/members`, { token: u.alice.token, body: { userId: u.erin.id } }), 201);
      err(await api('POST', `/v1/conversations/${g.id}/members`, { token: u.alice.token, body: { userId: u.erin.id } }), 409, 'already_member');
      const erinHistory = ok(await api('GET', `/v1/conversations/${g.id}/messages`, { token: u.erin.token })).messages;
      assert.ok(!erinHistory.some((m) => m.body === 'hello team'), 'new members cannot read history from before they joined');
      assert.match(erinHistory.at(-1).body, /added Erin/);
      ok(await api('PATCH', `/v1/conversations/${g.id}/members/${u.bob.id}`, { token: u.alice.token, body: { role: 'admin' } }));
      err(await api('DELETE', `/v1/conversations/${g.id}/members/${u.bob.id}`, { token: u.alice.token }), 403, 'cannot_remove_admin');
      ok(await api('PATCH', `/v1/conversations/${g.id}/members/${u.bob.id}`, { token: u.alice.token, body: { role: 'member' } }));
      err(await api('PATCH', `/v1/conversations/${g.id}/members/${u.alice.id}`, { token: u.alice.token, body: { role: 'member' } }), 409, 'last_admin');
      err(await api('PATCH', `/v1/conversations/${g.id}/members/${u.dave.id}`, { token: u.alice.token, body: { role: 'admin' } }), 404, 'member_not_found');
    });
    test('removing a member revokes access; members can leave; admin succession; empty group is deleted', async () => {
      err(await api('DELETE', `/v1/conversations/${g.id}/members/${u.carol.id}`, { token: u.bob.token }), 403, 'not_admin');
      ok(await api('DELETE', `/v1/conversations/${g.id}/members/${u.erin.id}`, { token: u.alice.token }));
      err(await api('GET', `/v1/conversations/${g.id}/messages`, { token: u.erin.token }), 404, 'conversation_not_found');
      const sync = ok(await api('GET', '/v1/sync', { token: u.erin.token }));
      assert.ok(!sync.conversationIds.includes(g.id), 'removed member learns about removal through sync');
      ok(await api('DELETE', `/v1/conversations/${g.id}/members/${u.alice.id}`, { token: u.alice.token })); // admin leaves
      const afterLeave = await convOf(u.bob, g.id);
      assert.equal(afterLeave.members.length, 2);
      assert.ok(afterLeave.members.some((m) => m.role === 'admin'), 'an admin is promoted automatically');
      ok(await api('DELETE', `/v1/conversations/${g.id}/members/${u.carol.id}`, { token: u.carol.token })); // plain member leaves
      const remaining = (await h.db.query('select user_id from conversation_members where conversation_id = $1', [g.id])).rows;
      assert.deepEqual(remaining.map((r) => r.user_id), [u.bob.id]);
      ok(await api('DELETE', `/v1/conversations/${g.id}/members/${u.bob.id}`, { token: u.bob.token })); // last member leaves
      assert.equal((await h.db.query('select 1 from conversations where id = $1', [g.id])).rowCount, 0);
    });
    test('direct conversations cannot be managed as groups', async () => {
      err(await api('POST', `/v1/conversations/${u.dm().id}/members`, { token: u.alice.token, body: { userId: u.carol.id } }), 400, 'not_group');
      err(await api('PATCH', `/v1/conversations/${u.dm().id}`, { token: u.alice.token, body: { title: 'x' } }), 400, 'not_group');
    });
  });

  describe('media (Cloudinary mocked at the fetch layer)', () => {
    const imgReq = (extra = {}) => ({ purpose: 'message', conversationId: u.dm().id, mimeType: 'image/png', fileName: 'cat.png', bytes: 2048, ...extra });
    let pendingImg;
    test('rules endpoint lists limits and allowed types', async () => {
      const r = ok(await api('GET', '/v1/media/rules', { token: u.alice.token }));
      assert.equal(r.maxBytes.image, 10 * 1024 * 1024);
      assert.equal(r.allowedMimeTypes['application/pdf'], 'document');
      assert.equal(r.allowedMimeTypes['image/svg+xml'], undefined);
    });
    test('authorization validates type, size, kind and conversation membership', async () => {
      err(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: imgReq({ mimeType: 'application/x-msdownload', fileName: 'a.exe' }) }), 415, 'unsupported_media_type');
      err(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: imgReq({ mimeType: 'image/svg+xml' }) }), 415, 'unsupported_media_type');
      err(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: imgReq({ bytes: 11 * 1024 * 1024 }) }), 413, 'file_too_large');
      err(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: imgReq({ kind: 'video' }) }), 400, 'kind_mismatch');
      err(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: imgReq({ conversationId: undefined }) }), 400, 'validation_error');
      err(await api('POST', '/v1/media/upload-authorization', { token: u.carol.token, body: imgReq() }), 404, 'conversation_not_found');
      err(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: imgReq({ purpose: 'avatar', mimeType: 'video/mp4' }) }), 415, 'unsupported_media_type');
    });
    test('image: authorize -> upload fails to complete -> upload -> complete -> send -> recipient gets a signed URL', async () => {
      const a = ok(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: imgReq() }), 201);
      pendingImg = a;
      assert.ok(a.upload.fields.signature && a.upload.fields.api_key);
      assert.ok(!JSON.stringify(a).includes('test-secret'), 'API secret never leaves the server');
      assert.equal(a.upload.fields.type, 'authenticated');
      assert.equal(a.media.status, 'pending');
      assert.equal(a.media.url, null);
      err(await api('POST', `/v1/media/${a.media.id}/complete`, { token: u.alice.token }), 409, 'upload_not_found');
      err(await api('POST', `/v1/conversations/${u.dm().id}/messages`, { token: u.alice.token, body: { mediaId: a.media.id } }), 409, 'media_not_ready');
      h.cloud.simulateUpload(a, { bytes: 2048, format: 'png', width: 640, height: 480 });
      err(await api('POST', `/v1/media/${a.media.id}/complete`, { token: u.bob.token }), 404, 'media_not_found'); // only the owner completes
      const done = ok(await api('POST', `/v1/media/${a.media.id}/complete`, { token: u.alice.token })).media;
      assert.equal(done.status, 'ready');
      assert.match(done.url, /\/image\/authenticated\/s--[\w-]{8}--\/v1700000000\/nodeshare\//);
      assert.match(done.thumbUrl, /c_limit,h_480,q_auto,w_480/);
      assert.equal(ok(await api('POST', `/v1/media/${a.media.id}/complete`, { token: u.alice.token })).media.id, done.id, 'complete is idempotent');
      // not yet attached to a message: only the owner may read it
      err(await api('GET', `/v1/media/${a.media.id}`, { token: u.bob.token }), 404, 'media_not_found');
      const msg = ok(await api('POST', `/v1/conversations/${u.dm().id}/messages`, { token: u.alice.token, body: { mediaId: a.media.id, body: 'look' } }), 201).message;
      assert.equal(msg.type, 'image');
      assert.equal(msg.media.width, 640);
      const bobSees = ok(await api('GET', `/v1/conversations/${u.dm().id}/messages?limit=100`, { token: u.bob.token })).messages.find((m) => m.id === msg.id);
      assert.equal(bobSees.media.url, done.url);
      assert.equal(ok(await api('GET', `/v1/media/${a.media.id}`, { token: u.bob.token })).media.url, done.url);
      err(await api('GET', `/v1/media/${a.media.id}`, { token: u.carol.token }), 404, 'media_not_found');
      err(await api('POST', `/v1/conversations/${u.dm().id}/messages`, { token: u.alice.token, body: { mediaId: a.media.id } }), 409, 'media_already_sent');
      u.imgMsg = msg;
    });
    test('forwarded media stays accessible to the new conversation; unsend revokes access', async () => {
      await befriend(u.bob, u.carol);
      const bc = ok(await api('POST', '/v1/conversations/direct', { token: u.bob.token, body: { userId: u.carol.id } })).conversation;
      ok(await api('POST', `/v1/messages/${u.imgMsg.id}/forward`, { token: u.bob.token, body: { conversationIds: [bc.id] } }), 201);
      assert.ok(ok(await api('GET', `/v1/media/${u.imgMsg.media.id}`, { token: u.carol.token })).media.url);
      ok(await api('DELETE', `/v1/messages/${u.imgMsg.id}?scope=everyone`, { token: u.alice.token }));
      const fwd = (await h.db.query(`select id from messages where conversation_id = $1 and forwarded`, [bc.id])).rows[0];
      ok(await api('DELETE', `/v1/messages/${fwd.id}?scope=everyone`, { token: u.bob.token }));
      err(await api('GET', `/v1/media/${u.imgMsg.media.id}`, { token: u.carol.token }), 404, 'media_not_found');
      err(await api('GET', `/v1/media/${u.imgMsg.media.id}`, { token: u.bob.token }), 404, 'media_not_found');
    });
    test('video, audio, voice message and document are all accepted with the right kinds', async () => {
      const cases = [
        ['video/mp4', 'clip.mp4', 'video', 'video', 'mp4', undefined],
        ['audio/mpeg', 'song.mp3', 'audio', 'audio', 'mp3', undefined],
        ['audio/webm;codecs=opus', 'voice.webm', 'voice', 'voice', 'webm', 'voice'],
        ['application/pdf', 'doc.pdf', 'document', 'document', 'pdf', undefined],
      ];
      for (const [mime, name, kind, type, format, reqKind] of cases) {
        const a = ok(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: imgReq({ mimeType: mime, fileName: name, kind: reqKind, bytes: 5000 }) }), 201);
        assert.equal(a.media.kind, kind);
        assert.equal(a.upload.resourceType, kind === 'document' ? 'raw' : 'video');
        h.cloud.simulateUpload(a, { bytes: 5000, format: kind === 'document' ? undefined : format, duration: kind === 'video' || kind === 'audio' || kind === 'voice' ? 12.5 : undefined });
        ok(await api('POST', `/v1/media/${a.media.id}/complete`, { token: u.alice.token }));
        const m = ok(await api('POST', `/v1/conversations/${u.dm().id}/messages`, { token: u.alice.token, body: { mediaId: a.media.id } }), 201).message;
        assert.equal(m.type, type);
        if (kind !== 'document') assert.equal(m.media.duration, 12.5);
        if (kind === 'document') assert.match(m.media.url, /\/raw\/authenticated\/s--[\w-]{8}--\/v\d+\/nodeshare\/.+\.pdf$/);
      }
    });
    test('oversized uploads detected after the fact are removed; provider outage leaves media pending', async () => {
      const a = ok(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: imgReq({ bytes: 1000 }) }), 201);
      h.cloud.simulateUpload(a, { bytes: 50 * 1024 * 1024, format: 'png' });
      err(await api('POST', `/v1/media/${a.media.id}/complete`, { token: u.alice.token }), 413, 'file_too_large');
      assert.ok(h.cloud.state.deleted.includes(a.upload.fields.public_id));
      assert.equal((await h.db.query('select 1 from media where id = $1', [a.media.id])).rowCount, 0);

      const b = ok(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: imgReq() }), 201);
      h.cloud.simulateUpload(b, { bytes: 2048, format: 'png' });
      h.cloud.state.mode = 'down';
      err(await api('POST', `/v1/media/${b.media.id}/complete`, { token: u.alice.token }), 502, 'media_provider_unavailable');
      h.cloud.state.mode = 'error';
      err(await api('POST', `/v1/media/${b.media.id}/complete`, { token: u.alice.token }), 502, 'media_provider_error');
      h.cloud.state.mode = 'ok';
      assert.equal((await h.db.query('select status from media where id = $1', [b.media.id])).rows[0].status, 'pending');
      ok(await api('POST', `/v1/media/${b.media.id}/complete`, { token: u.alice.token })); // recovers after reconnect
    });
    test('discard an unsent upload; sent media cannot be discarded', async () => {
      const a = ok(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: imgReq() }), 201);
      err(await api('DELETE', `/v1/media/${a.media.id}`, { token: u.bob.token }), 404, 'media_not_found');
      ok(await api('DELETE', `/v1/media/${a.media.id}`, { token: u.alice.token }));
      err(await api('GET', `/v1/media/${a.media.id}`, { token: u.alice.token }), 404, 'media_not_found');
      err(await api('DELETE', `/v1/media/${pendingImg.media.id}`, { token: u.alice.token }), 409, 'media_in_use');
    });
    test('profile and group pictures', async () => {
      const a = ok(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: { purpose: 'avatar', mimeType: 'image/jpeg', fileName: 'me.jpg', bytes: 4000 } }), 201);
      assert.equal(a.upload.fields.type, 'upload');
      h.cloud.simulateUpload(a, { bytes: 4000, format: 'jpg', width: 300, height: 300 });
      ok(await api('POST', `/v1/media/${a.media.id}/complete`, { token: u.alice.token }));
      const me = ok(await api('PATCH', '/v1/users/me', { token: u.alice.token, body: { avatarMediaId: a.media.id } })).user;
      assert.match(me.avatarUrl, /^https:\/\/res\.cloudinary\.com\/demo-cloud\/image\/upload\/c_fill,g_auto,h_256,w_256\/v\d+\/nodeshare\/avatars\//);
      err(await api('PATCH', '/v1/users/me', { token: u.bob.token, body: { avatarMediaId: a.media.id } }), 404, 'media_not_found');
      assert.equal(ok(await api('PATCH', '/v1/users/me', { token: u.alice.token, body: { avatarMediaId: null } })).user.avatarUrl, null);
      const g = ok(await api('POST', '/v1/conversations/group', { token: u.alice.token, body: { title: 'Pics', memberIds: [u.bob.id] } }), 201).conversation;
      err(await api('POST', '/v1/media/upload-authorization', { token: u.bob.token, body: { purpose: 'group_avatar', conversationId: g.id, mimeType: 'image/png', fileName: 'g.png', bytes: 100 } }), 403, 'not_admin');
      const ga = ok(await api('POST', '/v1/media/upload-authorization', { token: u.alice.token, body: { purpose: 'group_avatar', conversationId: g.id, mimeType: 'image/png', fileName: 'g.png', bytes: 100 } }), 201);
      h.cloud.simulateUpload(ga, { bytes: 100, format: 'png' });
      ok(await api('POST', `/v1/media/${ga.media.id}/complete`, { token: u.alice.token }));
      const upd = ok(await api('PATCH', `/v1/conversations/${g.id}`, { token: u.alice.token, body: { avatarMediaId: ga.media.id } })).conversation;
      assert.match(upd.avatarUrl, /image\/upload/);
    });
  });

  describe('sync, presence and privacy', () => {
    test('presence reflects real activity and honours privacy settings', async () => {
      ok(await api('GET', '/v1/sync', { token: u.alice.token }));
      let s = ok(await api('GET', '/v1/sync', { token: u.bob.token }));
      const a = s.presence.find((p) => p.userId === u.alice.id);
      assert.equal(a.online, true);
      assert.ok(a.lastSeenAt);
      assert.equal(s.presence.find((p) => p.userId === u.dave.id)?.online ?? false, false, 'dave never synced, so he is not shown online');
      ok(await api('PATCH', '/v1/users/me', { token: u.alice.token, body: { showOnline: false, showLastSeen: 'nobody' } }));
      s = ok(await api('GET', '/v1/sync', { token: u.bob.token }));
      const hidden = s.presence.find((p) => p.userId === u.alice.id);
      assert.equal(hidden.online, null);
      assert.equal(hidden.lastSeenAt, null);
      ok(await api('PATCH', '/v1/users/me', { token: u.alice.token, body: { showOnline: true, showLastSeen: 'friends' } }));
      assert.ok(ok(await api('GET', '/v1/sync', { token: u.bob.token })).presence.find((p) => p.userId === u.alice.id).lastSeenAt, 'friends still see last seen');
      assert.equal(ok(await api('GET', `/v1/users/${u.alice.id}`, { token: u.dave.token })).user.lastSeenAt, null, 'non-friends do not');
    });
    test('friendsVersion changes when relationships change; invalid cursor is rejected', async () => {
      const v1 = ok(await api('GET', '/v1/sync', { token: u.erin.token })).friendsVersion;
      await befriend(u.erin, u.dave);
      assert.notEqual(ok(await api('GET', '/v1/sync', { token: u.erin.token })).friendsVersion, v1);
      err(await api('GET', '/v1/sync?since=yesterday', { token: u.erin.token }), 400, 'validation_error');
    });
  });

  describe('coverage', () => {
    test('every registered endpoint was exercised successfully at least once', () => {
      const missing = routes.map((r) => `${r.method.toUpperCase()} ${r.path}`).filter((id) => !h.hits.has(id));
      assert.deepEqual(missing, [], `endpoints without a successful test request: ${missing.join(', ')}`);
    });
  });
});
