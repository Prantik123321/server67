'use strict';

const h = require('../controllers');
const { asyncHandler } = require('../utils/errors');
const { validate } = require('../utils/validate');
const { createRateLimiter } = require('../middleware/rateLimit');

const str = (o = {}) => ({ type: 'string', ...o });
const uuid = (o = {}) => ({ type: 'uuid', ...o });
const email = { type: 'email', required: true };
const password = str({ required: true, min: 8, max: 72, trim: false });
const USERNAME = { pattern: /^[A-Za-z0-9_]{3,24}$/, patternMessage: 'must be 3-24 characters: letters, numbers, underscore' };

/**
 * THE endpoint inventory. Every API route is declared here exactly once; the same table drives
 * request validation, authentication, the OpenAPI document and the endpoint coverage tests.
 */
const routes = [
  { method: 'get', path: '/health', auth: false, tag: 'System', summary: 'Service and dependency health', handler: h.health, errors: ['503 database unavailable (status "degraded")'] },

  { method: 'post', path: '/v1/auth/register', auth: false, limiter: 'auth', status: 201, tag: 'Auth', summary: 'Register a new account (Supabase Auth)',
    body: { email, password, username: str({ required: true, ...USERNAME }), displayName: str({ max: 50 }) },
    handler: h.register, errors: ['409 username_taken', '409 email_taken', '422 weak_password', '403 signup_disabled'] },
  { method: 'post', path: '/v1/auth/login', auth: false, limiter: 'auth', tag: 'Auth', summary: 'Sign in with email and password',
    body: { email, password: str({ required: true, max: 72, trim: false }) }, handler: h.login, errors: ['401 invalid_credentials', '403 email_not_confirmed'] },
  { method: 'post', path: '/v1/auth/refresh', auth: false, limiter: 'auth', tag: 'Auth', summary: 'Exchange a refresh token for a new session',
    body: { refreshToken: str({ required: true, max: 2048 }) }, handler: h.refresh, errors: ['401 session_expired'] },
  { method: 'post', path: '/v1/auth/logout', tag: 'Auth', summary: 'Sign out and revoke the current session', handler: h.logout },
  { method: 'post', path: '/v1/auth/password-reset', auth: false, limiter: 'auth', status: 202, tag: 'Auth', summary: 'Send a password reset email (never reveals whether the address exists)',
    body: { email }, handler: h.passwordReset },
  { method: 'post', path: '/v1/auth/resend-verification', auth: false, limiter: 'auth', status: 202, tag: 'Auth', summary: 'Resend the signup verification email',
    body: { email }, handler: h.resendVerification },
  { method: 'post', path: '/v1/auth/password-update', auth: false, limiter: 'auth', tag: 'Auth', summary: 'Set a new password using the recovery token from the reset email (used by the hosted /reset-password page)',
    body: { accessToken: str({ required: true, max: 4096 }), password }, handler: h.passwordUpdate, errors: ['401 session_expired (link expired)', '422 weak_password'] },
  { method: 'get', path: '/v1/auth/session', tag: 'Auth', summary: 'Validate the access token and return the signed-in profile', handler: h.session, errors: ['401 session_expired'] },

  { method: 'get', path: '/v1/users/me', tag: 'Users', summary: 'Get my profile and settings', handler: h.getMe },
  { method: 'patch', path: '/v1/users/me', tag: 'Users', summary: 'Update my profile, privacy and notification settings',
    body: {
      displayName: str({ min: 1, max: 50 }), bio: str({ max: 280 }), username: str(USERNAME),
      showLastSeen: { type: 'enum', values: ['everyone', 'friends', 'nobody'] }, showOnline: { type: 'boolean' },
      notificationSettings: { type: 'object', props: { desktop: { type: 'boolean' }, sound: { type: 'boolean' }, preview: { type: 'boolean' }, groups: { type: 'boolean' } } },
      avatarMediaId: uuid({ nullable: true }),
    }, handler: h.updateMe, errors: ['409 username_taken', '400 empty_update', '404 media_not_found'] },
  { method: 'get', path: '/v1/users/search', tag: 'Users', summary: 'Search users by username or display name',
    query: { q: str({ required: true, min: 2, max: 50 }) }, handler: h.searchUsers },
  { method: 'get', path: '/v1/users/username-available', auth: false, limiter: 'auth', tag: 'Users', summary: 'Check whether a username is free',
    query: { username: str({ required: true, ...USERNAME }) }, handler: h.usernameAvailable },
  { method: 'get', path: '/v1/users/:id', tag: 'Users', summary: 'Get another user\'s public profile', handler: h.getUser, errors: ['404 user_not_found'] },

  { method: 'get', path: '/v1/friends', tag: 'Friends', summary: 'List friends, incoming/outgoing requests and blocked users', handler: h.listFriends },
  { method: 'post', path: '/v1/friends/requests', status: 201, tag: 'Friends', summary: 'Send a friend request (auto-accepts a matching incoming request)',
    body: { userId: uuid({ required: true }) }, handler: h.sendFriendRequest, errors: ['400 invalid_target', '404 user_not_found', '409 already_friends', '409 request_exists', '409 user_blocked'] },
  { method: 'post', path: '/v1/friends/requests/:requestId/accept', tag: 'Friends', summary: 'Accept an incoming friend request', handler: h.acceptFriendRequest, errors: ['404 request_not_found'] },
  { method: 'post', path: '/v1/friends/requests/:requestId/reject', tag: 'Friends', summary: 'Reject an incoming friend request', handler: h.rejectFriendRequest, errors: ['404 request_not_found'] },
  { method: 'delete', path: '/v1/friends/requests/:requestId', tag: 'Friends', summary: 'Cancel an outgoing friend request', handler: h.cancelFriendRequest, errors: ['404 request_not_found'] },
  { method: 'delete', path: '/v1/friends/:userId', tag: 'Friends', summary: 'Remove a friend', handler: h.removeFriend, errors: ['404 not_friends'] },
  { method: 'post', path: '/v1/blocks', tag: 'Friends', summary: 'Block a user (also removes the friendship)', body: { userId: uuid({ required: true }) }, handler: h.blockUser, errors: ['400 invalid_target', '404 user_not_found'] },
  { method: 'delete', path: '/v1/blocks/:userId', tag: 'Friends', summary: 'Unblock a user', handler: h.unblockUser, errors: ['404 not_blocked'] },

  { method: 'get', path: '/v1/conversations', tag: 'Conversations', summary: 'List my conversations with unread counts and last message', handler: h.listConversations },
  { method: 'post', path: '/v1/conversations/direct', tag: 'Conversations', summary: 'Open (or create) a direct conversation with a friend',
    body: { userId: uuid({ required: true }) }, handler: h.createDirect, errors: ['403 not_friends', '403 blocked', '404 user_not_found'] },
  { method: 'post', path: '/v1/conversations/group', status: 201, tag: 'Groups', summary: 'Create a group',
    body: { title: str({ required: true, max: 60 }), memberIds: { type: 'array', items: uuid(), max: 99 } }, handler: h.createGroup, errors: ['403 cannot_add_user', '400 too_many_members'] },
  { method: 'get', path: '/v1/conversations/:conversationId', tag: 'Conversations', summary: 'Get a conversation I belong to', handler: h.getConversation, errors: ['404 conversation_not_found'] },
  { method: 'patch', path: '/v1/conversations/:conversationId', tag: 'Groups', summary: 'Rename a group or change its picture (admins)',
    body: { title: str({ min: 1, max: 60 }), avatarMediaId: uuid({ nullable: true }) }, handler: h.updateConversation, errors: ['403 not_admin', '400 not_group', '404 media_not_found'] },
  { method: 'patch', path: '/v1/conversations/:conversationId/settings', tag: 'Conversations', summary: 'Mute or unmute a conversation',
    body: { muted: { type: 'boolean', required: true } }, handler: h.conversationSettings },
  { method: 'post', path: '/v1/conversations/:conversationId/members', status: 201, tag: 'Groups', summary: 'Add a friend to a group (admins)',
    body: { userId: uuid({ required: true }) }, handler: h.addMember, errors: ['403 not_admin', '403 cannot_add_user', '409 already_member'] },
  { method: 'delete', path: '/v1/conversations/:conversationId/members/:userId', tag: 'Groups', summary: 'Remove a member (admins) or leave the group (self)',
    handler: h.removeMember, errors: ['403 not_admin', '403 cannot_remove_admin', '404 member_not_found'] },
  { method: 'patch', path: '/v1/conversations/:conversationId/members/:userId', tag: 'Groups', summary: 'Promote or demote a group administrator',
    body: { role: { type: 'enum', values: ['admin', 'member'], required: true } }, handler: h.setMemberRole, errors: ['403 not_admin', '409 last_admin', '404 member_not_found'] },
  { method: 'post', path: '/v1/conversations/:conversationId/read', tag: 'Messages', summary: 'Mark messages as read (sends a read receipt)',
    body: { seq: { type: 'integer', min: 0 } }, handler: h.markRead },
  { method: 'post', path: '/v1/conversations/:conversationId/typing', tag: 'Messages', summary: 'Signal that I am typing', handler: h.typing },

  { method: 'get', path: '/v1/conversations/:conversationId/messages', tag: 'Messages', summary: 'Page through message history (newest first by cursor)',
    query: { before: { type: 'integer', min: 1 }, limit: { type: 'integer', min: 1, max: 100 } }, handler: (req, ctx) => {
      req.input.query.limit = req.input.query.limit || 50;
      return h.listMessages(req, ctx);
    } },
  { method: 'post', path: '/v1/conversations/:conversationId/messages', status: 201, tag: 'Messages', summary: 'Send a text or media message (idempotent via clientId)',
    body: { body: str({ max: 4000, trim: false }), replyToId: uuid(), mediaId: uuid(), clientId: str({ min: 8, max: 64 }) }, handler: h.sendMessage,
    errors: ['400 invalid_reply', '403 blocked', '403 not_friends', '404 media_not_found', '409 media_not_ready', '409 media_already_sent'] },
  { method: 'get', path: '/v1/messages/search', tag: 'Messages', summary: 'Search message text in my conversations',
    query: { q: str({ required: true, min: 2, max: 100 }), conversationId: uuid() }, handler: h.searchMessages },
  { method: 'patch', path: '/v1/messages/:messageId', tag: 'Messages', summary: 'Edit my text message',
    body: { body: str({ required: true, max: 4000 }) }, handler: h.editMessage, errors: ['403 not_sender', '403 edit_window_expired', '409 message_deleted', '400 not_editable'] },
  { method: 'delete', path: '/v1/messages/:messageId', tag: 'Messages', summary: 'Delete a message for me or unsend it for everyone',
    query: { scope: { type: 'enum', values: ['me', 'everyone'] } }, handler: h.deleteMessage, errors: ['403 not_sender', '403 unsend_window_expired'] },
  { method: 'put', path: '/v1/messages/:messageId/reactions', tag: 'Messages', summary: 'Add a reaction',
    body: { emoji: str({ required: true, max: 16 }) }, handler: h.reactMessage, errors: ['409 message_deleted'] },
  { method: 'delete', path: '/v1/messages/:messageId/reactions/:emoji', tag: 'Messages', summary: 'Remove my reaction', handler: h.unreactMessage, errors: ['404 reaction_not_found'] },
  { method: 'post', path: '/v1/messages/:messageId/forward', status: 201, tag: 'Messages', summary: 'Forward a message to other conversations',
    body: { conversationIds: { type: 'array', items: uuid(), required: true, min: 1, max: 10 } }, handler: h.forwardMessage, errors: ['400 not_forwardable'] },

  { method: 'get', path: '/v1/media/rules', tag: 'Media', summary: 'Allowed file types and size limits', handler: h.mediaRules },
  { method: 'post', path: '/v1/media/upload-authorization', limiter: 'upload', status: 201, tag: 'Media', summary: 'Request a signed direct-upload authorization',
    body: {
      purpose: { type: 'enum', values: ['message', 'avatar', 'group_avatar'], required: true },
      conversationId: uuid(), kind: { type: 'enum', values: ['image', 'video', 'audio', 'voice', 'document'] },
      mimeType: str({ required: true, max: 120 }), fileName: str({ required: true, max: 255 }), bytes: { type: 'integer', required: true, min: 1 },
    }, handler: h.authorizeUpload, errors: ['413 file_too_large', '415 unsupported_media_type', '503 media_unavailable'] },
  { method: 'post', path: '/v1/media/:mediaId/complete', tag: 'Media', summary: 'Verify an upload with the storage provider and activate the media',
    handler: h.completeUpload, errors: ['409 upload_not_found', '413 file_too_large', '502 media_provider_error'] },
  { method: 'get', path: '/v1/media/:mediaId', tag: 'Media', summary: 'Get authorized media info with a signed delivery URL', handler: h.getMedia, errors: ['404 media_not_found'] },
  { method: 'delete', path: '/v1/media/:mediaId', tag: 'Media', summary: 'Discard an unsent upload', handler: h.deleteMedia, errors: ['409 media_in_use'] },

  { method: 'get', path: '/v1/sync', tag: 'Sync', summary: 'Incremental sync: changed messages/conversations, typing, presence (also the presence heartbeat)',
    query: { since: { type: 'iso' } }, handler: h.sync },
];

function paramSpec(route) {
  const spec = {};
  for (const m of route.path.matchAll(/:(\w+)/g)) {
    spec[m[1]] = m[1] === 'emoji' ? str({ required: true, max: 16 }) : /Id$|^id$/.test(m[1]) ? uuid({ required: true }) : uuid({ required: true });
  }
  return spec;
}

function mountRoutes(app, ctx) {
  const { rateLimit } = ctx.config;
  const limiters = {
    default: createRateLimiter({ name: 'api', windowMs: rateLimit.windowMs, max: rateLimit.max }),
    auth: createRateLimiter({ name: 'auth', windowMs: rateLimit.windowMs, max: rateLimit.authMax }),
    upload: createRateLimiter({ name: 'upload', windowMs: rateLimit.windowMs, max: rateLimit.uploadMax }),
  };
  for (const route of routes) {
    const chain = [limiters[route.limiter || 'default']];
    if (route.auth !== false) chain.push(ctx.authMw);
    const params = paramSpec(route);
    chain.push(
      asyncHandler(async (req, res) => {
        res.setHeader('X-Route-Id', `${route.method.toUpperCase()} ${route.path}`);
        req.input = {
          params: validate(params, req.params),
          query: validate(route.query, req.query),
          body: validate(route.body, req.body),
        };
        const result = await route.handler(req, ctx);
        if (result === undefined) return res.status(204).end();
        return res.status(res.locals.status || route.status || 200).json(result);
      }),
    );
    app[route.method](route.path, ...chain);
  }
}

module.exports = { routes, mountRoutes, paramSpec };
