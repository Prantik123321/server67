'use strict';

const { E } = require('../utils/errors');

/** Registration / session flows. Identity and passwords live exclusively in Supabase Auth. */
function createAccounts({ db, auth, users, audit, authMw }) {
  return {
    async register(input, ip) {
      if (!(await users.usernameAvailable(input.username))) throw E.conflict('username_taken', 'That username is already taken');
      const { user, session } = await auth.signUp({
        email: input.email,
        password: input.password,
        metadata: { username: input.username, display_name: input.displayName || input.username },
      });
      // Supabase hides duplicate emails by returning a user without identities: do not create a profile for it.
      const fake = Array.isArray(user.identities) && user.identities.length === 0;
      if (user.id && !fake) {
        try {
          await db.query(
            `insert into profiles (id, username, display_name) values ($1,$2,$3) on conflict (id) do nothing`,
            [user.id, input.username, (input.displayName || input.username).slice(0, 50)],
          );
        } catch (err) {
          if (err.code !== '23505') throw err; // username raced: ensureProfile() assigns a unique fallback on first login
        }
      }
      await audit.log('auth.register', { userId: fake ? null : user.id, ip });
      return { user: { id: fake ? null : user.id, email: input.email }, session, emailVerificationRequired: !session };
    },
    async login(input, ip) {
      try {
        const session = await auth.signIn(input);
        await users.ensureProfile(session.user);
        await audit.log('auth.login', { userId: session.user.id, ip });
        return session;
      } catch (err) {
        if (err.status === 401 || err.status === 403) await audit.log('auth.login_failed', { code: err.code, ip });
        throw err;
      }
    },
    refresh: (refreshToken) => auth.refresh(refreshToken),
    async logout(req) {
      authMw.invalidate(req.tokenKey);
      await auth.signOut(req.token);
      await audit.log('auth.logout', { userId: req.user.id, ip: req.ip });
      return { loggedOut: true };
    },
    async requestPasswordReset(email, ip) {
      try {
        await auth.recover(email);
      } catch (err) {
        if (err.status !== 429 && err.status < 500) return; // never reveal whether the address exists
        throw err;
      }
      await audit.log('auth.password_reset_requested', { ip });
    },
    async updatePassword(token, password, ip) {
      await auth.updatePassword(token, password);
      await audit.log('auth.password_updated', { ip });
    },
    async resendVerification(email) {
      try {
        await auth.resend(email);
      } catch (err) {
        if (err.status !== 429 && err.status < 500) return;
        throw err;
      }
    },
  };
}

module.exports = { createAccounts };
