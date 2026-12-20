// HTTP client for the NodeShare server: JSON, timeouts, single-flight token refresh, normalized errors.

export class ApiError extends Error {
  constructor({ status = 0, code = 'unknown_error', message = 'Something went wrong', details, retryAfter, requestId }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfter = retryAfter;
    this.requestId = requestId;
  }
  get isNetwork() {
    return this.code === 'network_error' || this.code === 'timeout';
  }
  get isAuth() {
    return this.status === 401;
  }
}

const AUTH_CODES = new Set(['session_expired', 'unauthorized']);

export function createHttp({ baseUrl, session, fetchImpl = (...a) => fetch(...a), timeoutMs = 15000, onSessionExpired = () => {} }) {
  let refreshing = null;

  async function raw(method, path, { body, query, auth = true, signal } = {}) {
    const qs = query ? Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&') : '';
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const s = session.get();
    if (auth && s?.accessToken) headers.Authorization = `Bearer ${s.accessToken}`;
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (signal) signals.push(signal);
    let res;
    try {
      res = await fetchImpl(`${baseUrl}${path}${qs ? `?${qs}` : ''}`, {
        method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.any(signals),
      });
    } catch (e) {
      if (signal?.aborted) throw new ApiError({ code: 'aborted', message: 'Request cancelled' });
      const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      throw new ApiError({ code: timedOut ? 'timeout' : 'network_error', message: timedOut ? 'The server took too long to respond' : 'Cannot reach the server. Check your internet connection.' });
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = undefined;
    }
    if (!res.ok) {
      const e = data?.error;
      throw new ApiError({
        status: res.status, code: e?.code || (res.status === 429 ? 'rate_limited' : 'http_error'),
        message: e?.message || `Server responded with status ${res.status}`, details: e?.details,
        retryAfter: Number(res.headers.get('retry-after')) || undefined, requestId: e?.requestId,
      });
    }
    if (data === undefined || (data === null && res.status !== 204)) {
      throw new ApiError({ status: res.status, code: 'invalid_response', message: 'The server sent an unreadable response' });
    }
    return data;
  }

  function refresh() {
    if (!refreshing) {
      refreshing = (async () => {
        const s = session.get();
        if (!s?.refreshToken) throw new ApiError({ status: 401, code: 'session_expired', message: 'Please sign in again' });
        const r = await raw('POST', '/v1/auth/refresh', { body: { refreshToken: s.refreshToken }, auth: false });
        await session.set(r.session);
        return r.session;
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  async function request(method, path, opts = {}) {
    const auth = opts.auth !== false;
    const s = session.get();
    if (auth && s && s.expiresAt * 1000 - Date.now() < 60_000) {
      try {
        await refresh();
      } catch (e) {
        if (!e.isNetwork) {
          onSessionExpired(e);
          throw e;
        }
      }
    }
    try {
      return await raw(method, path, opts);
    } catch (e) {
      if (auth && !opts._retried && e.status === 401 && AUTH_CODES.has(e.code)) {
        try {
          await refresh();
        } catch (re) {
          if (!re.isNetwork) onSessionExpired(re);
          throw re;
        }
        return request(method, path, { ...opts, _retried: true });
      }
      if (method === 'GET' && !opts._retried && (e.status === 502 || e.status === 503)) {
        await new Promise((r) => setTimeout(r, 800));
        return request(method, path, { ...opts, _retried: true });
      }
      throw e;
    }
  }
  return { request, refresh };
}

export function createApi(http) {
  const r = http.request;
  const enc = encodeURIComponent;
  return {
    register: (b) => r('POST', '/v1/auth/register', { auth: false, body: b }),
    login: (b) => r('POST', '/v1/auth/login', { auth: false, body: b }),
    logout: () => r('POST', '/v1/auth/logout'),
    resetPassword: (email) => r('POST', '/v1/auth/password-reset', { auth: false, body: { email } }),
    resendVerification: (email) => r('POST', '/v1/auth/resend-verification', { auth: false, body: { email } }),
    session: () => r('GET', '/v1/auth/session'),
    usernameAvailable: (username) => r('GET', '/v1/users/username-available', { auth: false, query: { username } }),

    me: () => r('GET', '/v1/users/me'),
    updateMe: (patch) => r('PATCH', '/v1/users/me', { body: patch }),
    searchUsers: (q) => r('GET', '/v1/users/search', { query: { q } }),
    getUser: (id) => r('GET', `/v1/users/${id}`),

    friends: () => r('GET', '/v1/friends'),
    sendFriendRequest: (userId) => r('POST', '/v1/friends/requests', { body: { userId } }),
    acceptRequest: (id) => r('POST', `/v1/friends/requests/${id}/accept`),
    rejectRequest: (id) => r('POST', `/v1/friends/requests/${id}/reject`),
    cancelRequest: (id) => r('DELETE', `/v1/friends/requests/${id}`),
    removeFriend: (userId) => r('DELETE', `/v1/friends/${userId}`),
    block: (userId) => r('POST', '/v1/blocks', { body: { userId } }),
    unblock: (userId) => r('DELETE', `/v1/blocks/${userId}`),

    conversations: () => r('GET', '/v1/conversations'),
    openDirect: (userId) => r('POST', '/v1/conversations/direct', { body: { userId } }),
    createGroup: (title, memberIds) => r('POST', '/v1/conversations/group', { body: { title, memberIds } }),
    getConversation: (id) => r('GET', `/v1/conversations/${id}`),
    updateConversation: (id, patch) => r('PATCH', `/v1/conversations/${id}`, { body: patch }),
    setMuted: (id, muted) => r('PATCH', `/v1/conversations/${id}/settings`, { body: { muted } }),
    addMember: (id, userId) => r('POST', `/v1/conversations/${id}/members`, { body: { userId } }),
    removeMember: (id, userId) => r('DELETE', `/v1/conversations/${id}/members/${userId}`),
    setRole: (id, userId, role) => r('PATCH', `/v1/conversations/${id}/members/${userId}`, { body: { role } }),
    markRead: (id, seq) => r('POST', `/v1/conversations/${id}/read`, { body: seq ? { seq } : {} }),
    typing: (id) => r('POST', `/v1/conversations/${id}/typing`),

    messages: (id, { before, limit = 50 } = {}) => r('GET', `/v1/conversations/${id}/messages`, { query: { before, limit } }),
    sendMessage: (id, body) => r('POST', `/v1/conversations/${id}/messages`, { body }),
    searchMessages: (q, conversationId) => r('GET', '/v1/messages/search', { query: { q, conversationId } }),
    editMessage: (id, body) => r('PATCH', `/v1/messages/${id}`, { body: { body } }),
    deleteMessage: (id, scope) => r('DELETE', `/v1/messages/${id}`, { query: { scope } }),
    react: (id, emoji) => r('PUT', `/v1/messages/${id}/reactions`, { body: { emoji } }),
    unreact: (id, emoji) => r('DELETE', `/v1/messages/${id}/reactions/${enc(emoji)}`),
    forward: (id, conversationIds) => r('POST', `/v1/messages/${id}/forward`, { body: { conversationIds } }),

    mediaRules: () => r('GET', '/v1/media/rules'),
    authorizeUpload: (b) => r('POST', '/v1/media/upload-authorization', { body: b }),
    completeUpload: (id) => r('POST', `/v1/media/${id}/complete`),
    getMedia: (id) => r('GET', `/v1/media/${id}`),
    deleteMedia: (id) => r('DELETE', `/v1/media/${id}`),

    sync: (since, signal) => r('GET', '/v1/sync', { query: { since }, signal }),
  };
}

/** Maps any error to text that is safe and helpful to show to the user. */
export function describeError(e) {
  if (!(e instanceof ApiError)) return 'Unexpected error. Please try again.';
  if (e.isNetwork) return e.message;
  if (e.code === 'validation_error' && Array.isArray(e.details) && e.details.length) return `${e.details[0].field || 'Input'} ${e.details[0].message}`;
  if (e.code === 'rate_limited') return `Too many requests. Try again in ${e.retryAfter || 'a few'} seconds.`;
  if (e.code === 'database_unavailable' || e.status === 502 || e.status === 503) return 'The server is temporarily unavailable. Please retry shortly.';
  if (e.code === 'invalid_response') return e.message;
  return e.message;
}
