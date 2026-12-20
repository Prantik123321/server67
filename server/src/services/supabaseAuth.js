'use strict';

const { AppError } = require('../utils/errors');

function mapError(status, data) {
  const code = data?.error_code || data?.code || data?.error || '';
  const msg = data?.msg || data?.message || data?.error_description || '';
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(msg)) {
    return new AppError(401, 'invalid_credentials', 'Invalid email or password');
  }
  if (code === 'email_not_confirmed' || /email not confirmed/i.test(msg)) {
    return new AppError(403, 'email_not_confirmed', 'Please verify your email address before signing in');
  }
  if (code === 'user_already_exists' || code === 'email_exists') return new AppError(409, 'email_taken', 'An account with this email already exists');
  if (code === 'weak_password') return new AppError(422, 'weak_password', msg || 'Password is too weak');
  if (code === 'signup_disabled') return new AppError(403, 'signup_disabled', 'Registration is currently disabled');
  if (status === 429 || /rate_limit/.test(code)) return new AppError(429, 'rate_limited', 'Too many attempts, please try again later');
  if (status === 401 || status === 403 || /refresh_token|session_not_found|session_expired|bad_jwt|invalid_jwt/.test(code) || /jwt|refresh token/i.test(msg)) {
    return new AppError(401, 'session_expired', 'Your session has expired, please sign in again');
  }
  if (status >= 500) return new AppError(502, 'auth_provider_error', 'The authentication service returned an error');
  return new AppError(400, 'auth_error', msg || 'Authentication request failed');
}

function toUser(u) {
  return {
    id: u.id,
    email: u.email || null,
    emailConfirmed: Boolean(u.email_confirmed_at || u.confirmed_at),
    metadata: u.user_metadata || {},
    identities: u.identities,
  };
}

function toSession(d) {
  if (!d || !d.access_token) return null;
  return {
    accessToken: d.access_token,
    refreshToken: d.refresh_token,
    expiresAt: d.expires_at || Math.floor(Date.now() / 1000) + (d.expires_in || 3600),
    user: d.user ? toUser(d.user) : null,
  };
}

/** Thin GoTrue (Supabase Auth) REST client. Uses only the publishable key. */
function createSupabaseAuth(config, fetchImpl = fetch) {
  const base = `${config.supabase.url}/auth/v1`;
  async function call(method, path, { body, token } = {}) {
    const headers = { apikey: config.supabase.publishableKey, 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    let res;
    try {
      res = await fetchImpl(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000) });
    } catch {
      throw new AppError(502, 'auth_provider_unavailable', 'The authentication service is unreachable');
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON body */
    }
    if (!res.ok) throw mapError(res.status, data);
    return data;
  }
  const redirect = config.emailRedirectUrl ? `?redirect_to=${encodeURIComponent(config.emailRedirectUrl)}` : '';
  return {
    async signUp({ email, password, metadata }) {
      const d = await call('POST', `/signup${redirect}`, { body: { email, password, data: metadata } });
      if (d?.access_token) return { user: toUser(d.user), session: toSession(d) };
      return { user: toUser(d?.user || d || {}), session: null };
    },
    async signIn({ email, password }) {
      return toSession(await call('POST', '/token?grant_type=password', { body: { email, password } }));
    },
    async refresh(refreshToken) {
      return toSession(await call('POST', '/token?grant_type=refresh_token', { body: { refresh_token: refreshToken } }));
    },
    async getUser(token) {
      return toUser(await call('GET', '/user', { token }));
    },
    async signOut(token) {
      await call('POST', '/logout', { token });
    },
    async recover(email) {
      await call('POST', `/recover${redirect}`, { body: { email } });
    },
    async updatePassword(token, password) {
      await call('PUT', '/user', { token, body: { password } });
    },
    async resend(email) {
      await call('POST', '/resend', { body: { type: 'signup', email } });
    },
  };
}

module.exports = { createSupabaseAuth };
