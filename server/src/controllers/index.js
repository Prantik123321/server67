'use strict';

/**
 * Route handlers. Each handler receives (req, ctx) and returns the JSON body.
 * Business logic lives in services/*; this layer only maps validated input to service calls and
 * shapes the response objects that the desktop client and the tests rely on.
 * Returning `undefined` produces a 204 (not used by the current API).
 */

const publicSession = (s) => (s ? { accessToken: s.accessToken, refreshToken: s.refreshToken, expiresAt: s.expiresAt } : null);

module.exports = {
  /* ---------------------------------------------------------------- system */
  health: async (req, ctx) => {
    let database = 'ok';
    let schema = 'not_checked';
    let databaseError;

    // Check the database connection separately from schema installation.
    try {
      await ctx.db.ping();
    } catch (err) {
      database = 'unavailable';
      databaseError = err.code || err.name || 'unknown';
    }

    if (database === 'ok') {
      try {
        const result = await ctx.db.query('select 1 from schema_migrations where name = $1 limit 1', ['001_init.sql']);
        schema = result.rowCount > 0 ? 'ready' : 'not_applied';
      } catch {
        schema = 'not_applied';
      }
    }

    const healthy = database === 'ok' && schema === 'ready';
    if (!healthy) req.res.locals.status = 503;

    return {
      status: healthy ? 'ok' : 'degraded',
      time: new Date().toISOString(),
      checks: {
        database,
        schema,
        mediaStorage: ctx.config.mediaEnabled ? 'configured' : 'not_configured',
        auditLog: ctx.audit.enabled ? 'mongodb' : 'log_only',
        jwtVerification: ctx.jwt?.enabled ? 'local+provider' : 'provider',
      },
      ...(databaseError ? { hint: `Database error code: ${databaseError}. Check SUPABASE_DB_URL (use the Transaction pooler string, port 6543, correct password).` } : {}),
    };
  },

  /* ------------------------------------------------------------------ auth */
  register: async (req, ctx) => {
    const r = await ctx.accounts.register(req.input.body, req.ip);
    return { user: r.user, session: publicSession(r.session), emailVerificationRequired: r.emailVerificationRequired };
  },
  login: async (req, ctx) => {
    const session = await ctx.accounts.login(req.input.body, req.ip);
    const profile = await ctx.users.ensureProfile(session.user);
    return { user: ctx.users.getMe({ profile, email: session.user.email }), session: publicSession(session) };
  },
  refresh: async (req, ctx) => {
    const session = await ctx.accounts.refresh(req.input.body.refreshToken);
    if (!session) {
      const { E } = require('../utils/errors');
      throw E.unauthorized('Your session has expired, please sign in again', 'session_expired');
    }
    return { session: publicSession(session) };
  },
  logout: (req, ctx) => ctx.accounts.logout(req),
  passwordReset: async (req, ctx) => {
    await ctx.accounts.requestPasswordReset(req.input.body.email, req.ip);
    return { ok: true };
  },
  resendVerification: async (req, ctx) => {
    await ctx.accounts.resendVerification(req.input.body.email);
    return { ok: true };
  },
  passwordUpdate: async (req, ctx) => {
    await ctx.accounts.updatePassword(req.input.body.accessToken, req.input.body.password, req.ip);
    return { updated: true };
  },
  session: (req, ctx) => ({ user: ctx.users.getMe(req.user) }),

  /* ----------------------------------------------------------------- users */
  getMe: (req, ctx) => ({ user: ctx.users.getMe(req.user) }),
  updateMe: async (req, ctx) => {
    const user = await ctx.users.updateMe(req.user, req.input.body);
    ctx.authMw.invalidate(req.tokenKey); // next request reloads the fresh profile
    return { user };
  },
  searchUsers: async (req, ctx) => ({ users: await ctx.users.search(req.user.id, req.input.query.q) }),
  usernameAvailable: async (req, ctx) => ({ available: await ctx.users.usernameAvailable(req.input.query.username) }),
  getUser: async (req, ctx) => ({ user: await ctx.users.getById(req.user.id, req.input.params.id) }),

  /* --------------------------------------------------------------- friends */
  listFriends: (req, ctx) => ctx.friends.list(req.user.id),
  sendFriendRequest: (req, ctx) => ctx.friends.sendRequest(req.user.id, req.input.body.userId),
  acceptFriendRequest: (req, ctx) => ctx.friends.accept(req.user.id, req.input.params.requestId),
  rejectFriendRequest: (req, ctx) => ctx.friends.reject(req.user.id, req.input.params.requestId),
  cancelFriendRequest: (req, ctx) => ctx.friends.cancel(req.user.id, req.input.params.requestId),
  removeFriend: (req, ctx) => ctx.friends.remove(req.user.id, req.input.params.userId),
  blockUser: (req, ctx) => ctx.friends.block(req.user.id, req.input.body.userId),
  unblockUser: (req, ctx) => ctx.friends.unblock(req.user.id, req.input.params.userId),

  /* --------------------------------------------------------- conversations */
  listConversations: async (req, ctx) => ({ conversations: await ctx.conversations.list(req.user.id) }),
  createDirect: async (req, ctx) => ({ conversation: await ctx.conversations.createDirect(req.user, req.input.body.userId) }),
  createGroup: async (req, ctx) => ({
    conversation: await ctx.conversations.createGroup(req.user, { title: req.input.body.title, memberIds: req.input.body.memberIds || [] }),
  }),
  getConversation: async (req, ctx) => ({ conversation: await ctx.conversations.get(req.user.id, req.input.params.conversationId) }),
  updateConversation: async (req, ctx) => ({
    conversation: await ctx.conversations.update(req.user, req.input.params.conversationId, req.input.body),
  }),
  conversationSettings: (req, ctx) => ctx.conversations.setMuted(req.user, req.input.params.conversationId, req.input.body.muted),
  addMember: async (req, ctx) => ({
    conversation: await ctx.conversations.addMember(req.user, req.input.params.conversationId, req.input.body.userId),
  }),
  removeMember: (req, ctx) => ctx.conversations.removeMember(req.user, req.input.params.conversationId, req.input.params.userId),
  setMemberRole: async (req, ctx) => ({
    conversation: await ctx.conversations.setRole(req.user, req.input.params.conversationId, req.input.params.userId, req.input.body.role),
  }),
  markRead: (req, ctx) => ctx.conversations.markRead(req.user, req.input.params.conversationId, req.input.body.seq),
  typing: (req, ctx) => ctx.conversations.typing(req.user, req.input.params.conversationId),

  /* -------------------------------------------------------------- messages */
  listMessages: (req, ctx) =>
    ctx.messages.list(req.user, req.input.params.conversationId, { before: req.input.query.before, limit: req.input.query.limit || 50 }),
  sendMessage: async (req, ctx) => {
    const r = await ctx.messages.send(req.user, req.input.params.conversationId, req.input.body);
    if (r.duplicate) req.res.locals.status = 200; // idempotent replay is not a creation
    return r;
  },
  searchMessages: async (req, ctx) => ({
    messages: await ctx.messages.search(req.user, req.input.query.q, req.input.query.conversationId),
  }),
  editMessage: async (req, ctx) => ({ message: await ctx.messages.edit(req.user, req.input.params.messageId, req.input.body.body) }),
  deleteMessage: (req, ctx) => ctx.messages.remove(req.user, req.input.params.messageId, req.input.query.scope || 'me'),
  reactMessage: async (req, ctx) => ({ message: await ctx.messages.react(req.user, req.input.params.messageId, req.input.body.emoji) }),
  unreactMessage: async (req, ctx) => ({ message: await ctx.messages.unreact(req.user, req.input.params.messageId, req.input.params.emoji) }),
  forwardMessage: async (req, ctx) => ({
    messages: await ctx.messages.forward(req.user, req.input.params.messageId, req.input.body.conversationIds),
  }),

  /* ----------------------------------------------------------------- media */
  mediaRules: (req, ctx) => ctx.media.rules(),
  authorizeUpload: (req, ctx) => ctx.media.authorizeUpload(req.user, req.input.body),
  completeUpload: async (req, ctx) => ({ media: await ctx.media.complete(req.user, req.input.params.mediaId) }),
  getMedia: async (req, ctx) => ({ media: await ctx.media.get(req.user, req.input.params.mediaId) }),
  deleteMedia: (req, ctx) => ctx.media.abort(req.user, req.input.params.mediaId),

  /* ------------------------------------------------------------------ sync */
  sync: (req, ctx) => ctx.sync.sync(req.user.id, req.input.query.since),
};
