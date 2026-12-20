'use strict';

const { createDb } = require('../config/db');
const { createSupabaseAuth } = require('./supabaseAuth');
const { createCloudinary } = require('./cloudinary');
const { createAudit } = require('./audit');
const { createJwtVerifier } = require('./jwt');
const { createUsers } = require('./users');
const { createFriends } = require('./friends');
const { createMedia } = require('./media');
const { createMessageView } = require('./messageView');
const { createConversations } = require('./conversations');
const { createMessages } = require('./messages');
const { createSync } = require('./sync');
const { createAccounts } = require('./accounts');
const { createAuthMiddleware } = require('../middleware/auth');

/** Builds the dependency graph. Any provider can be replaced through `overrides` (used by tests). */
function buildContext(config, overrides = {}) {
  const db = overrides.db || createDb(config);
  const auth = overrides.auth || createSupabaseAuth(config);
  const cloudinary = overrides.cloudinary || createCloudinary(config);
  const audit = overrides.audit || createAudit(config);
  const jwt = overrides.jwt || createJwtVerifier(config);
  const users = createUsers({ db, config, cloudinary });
  const authMw = createAuthMiddleware({ auth, users, jwt });
  const view = createMessageView({ db, cloudinary });
  const friends = createFriends({ db, config, users });
  const media = createMedia({ db, config, cloudinary });
  const conversations = createConversations({ db, config, cloudinary, users, view });
  const messages = createMessages({ db, config, view });
  const sync = createSync({ db, config, conversations, users, view });
  const accounts = createAccounts({ db, auth, users, audit, authMw });
  return { config, db, jwt, auth, cloudinary, audit, users, authMw, view, friends, media, conversations, messages, sync, accounts };
}

module.exports = { buildContext };
