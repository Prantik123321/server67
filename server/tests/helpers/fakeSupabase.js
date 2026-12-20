'use strict';
// MOCK of Supabase Auth (GoTrue) used only by tests. It implements the subset of /auth/v1 that NodeShare calls.

const http = require('http');
const crypto = require('crypto');

const PUBLISHABLE_KEY = 'test-publishable-key';

function startFakeSupabase() {
  const users = new Map(); // email -> user
  const access = new Map(); // token -> { userId, expired }
  const refresh = new Map(); // token -> userId
  const state = { confirmEmail: false, down: false, recoveries: [], resends: [] };
  const sockets = new Set();

  const session = (u) => {
    const at = `at_${crypto.randomBytes(12).toString('hex')}`;
    const rt = `rt_${crypto.randomBytes(12).toString('hex')}`;
    access.set(at, { userId: u.id, expired: false });
    refresh.set(rt, u.id);
    return { access_token: at, refresh_token: rt, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: publicUser(u) };
  };
  const publicUser = (u) => ({
    id: u.id, email: u.email, email_confirmed_at: u.confirmed ? new Date().toISOString() : null,
    user_metadata: u.metadata, identities: [{ id: u.id }],
  });
  const userById = (id) => [...users.values()].find((u) => u.id === id);

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const send = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(body === undefined ? '' : JSON.stringify(body));
      };
      if (state.down) return req.socket.destroy();
      if (req.headers.apikey !== PUBLISHABLE_KEY) return send(401, { error_code: 'invalid_api_key', msg: 'Invalid API key' });
      let body = {};
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      } catch {
        return send(400, { msg: 'bad json' });
      }
      const url = new URL(req.url, 'http://x');
      const route = `${req.method} ${url.pathname}`;
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];

      if (route === 'POST /auth/v1/signup') {
        if (!body.password || body.password.length < 8) return send(422, { error_code: 'weak_password', msg: 'Password should be at least 8 characters.' });
        const existing = users.get(body.email);
        if (existing) {
          if (state.confirmEmail) return send(200, { ...publicUser(existing), id: crypto.randomUUID(), identities: [] });
          return send(422, { error_code: 'user_already_exists', msg: 'User already registered' });
        }
        const u = { id: crypto.randomUUID(), email: body.email, password: body.password, confirmed: !state.confirmEmail, metadata: body.data || {} };
        users.set(u.email, u);
        return send(200, state.confirmEmail ? publicUser(u) : session(u));
      }
      if (route === 'POST /auth/v1/token') {
        const grant = url.searchParams.get('grant_type');
        if (grant === 'password') {
          const u = users.get(body.email);
          if (!u || u.password !== body.password) return send(400, { error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
          if (!u.confirmed) return send(400, { error_code: 'email_not_confirmed', msg: 'Email not confirmed' });
          return send(200, session(u));
        }
        if (grant === 'refresh_token') {
          const uid = refresh.get(body.refresh_token);
          if (!uid) return send(400, { error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' });
          refresh.delete(body.refresh_token);
          return send(200, session(userById(uid)));
        }
      }
      if (route === 'GET /auth/v1/user') {
        const t = bearer && access.get(bearer);
        if (!t || t.expired) return send(401, { error_code: 'bad_jwt', msg: 'invalid JWT: token is expired' });
        return send(200, publicUser(userById(t.userId)));
      }
      if (route === 'PUT /auth/v1/user') {
        const t = bearer && access.get(bearer);
        if (!t || t.expired) return send(401, { error_code: 'bad_jwt', msg: 'invalid JWT' });
        if (!body.password || body.password.length < 8) return send(422, { error_code: 'weak_password', msg: 'Password should be at least 8 characters.' });
        userById(t.userId).password = body.password;
        return send(200, publicUser(userById(t.userId)));
      }
      if (route === 'POST /auth/v1/logout') {
        if (!bearer || !access.has(bearer)) return send(401, { error_code: 'bad_jwt', msg: 'invalid JWT' });
        access.delete(bearer);
        return send(204);
      }
      if (route === 'POST /auth/v1/recover') {
        state.recoveries.push(body.email);
        return send(200, {});
      }
      if (route === 'POST /auth/v1/resend') {
        state.resends.push(body.email);
        return send(200, {});
      }
      return send(404, { msg: 'not found' });
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });

  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        state,
        confirm: (email) => { users.get(email).confirmed = true; },
        expire: (token) => { access.get(token).expired = true; },
        close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(r); }),
      }),
    ),
  );
}

module.exports = { startFakeSupabase, PUBLISHABLE_KEY };
