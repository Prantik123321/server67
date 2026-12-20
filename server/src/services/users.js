'use strict';

const crypto = require('crypto');
const { E, AppError } = require('../utils/errors');
const { profileDto, ownProfileDto, mediaDto } = require('../models/dto');
const { escapeLike } = require('./shared');

const USERNAME_RE = /^[A-Za-z0-9_]{3,24}$/;

function createUsers({ db, config, cloudinary }) {
  async function getFriendSet(userId, q = db) {
    const r = await q.query(
      `select case when requester_id = $1 then addressee_id else requester_id end as id
         from friendships where status = 'accepted' and (requester_id = $1 or addressee_id = $1)`,
      [userId],
    );
    return new Set(r.rows.map((x) => x.id));
  }

  async function ensureProfile(authUser) {
    const found = await db.query('select * from profiles where id = $1', [authUser.id]);
    if (found.rows[0]) return found.rows[0];
    const meta = authUser.metadata || {};
    let username = USERNAME_RE.test(meta.username || '') ? meta.username : `user_${authUser.id.replace(/-/g, '').slice(0, 8)}`;
    const displayName = String(meta.display_name || username).slice(0, 50) || username;
    for (let i = 0; i < 5; i++) {
      try {
        const r = await db.query(
          `insert into profiles (id, username, display_name) values ($1,$2,$3)
           on conflict (id) do update set id = excluded.id returning *`,
          [authUser.id, username, displayName],
        );
        return r.rows[0];
      } catch (err) {
        if (err.code !== '23505') throw err;
        username = `${username.slice(0, 17)}_${crypto.randomBytes(3).toString('hex')}`;
      }
    }
    throw new AppError(500, 'profile_create_failed', 'Could not create a profile for this account');
  }

  async function usernameAvailable(username) {
    const r = await db.query('select 1 from profiles where lower(username) = lower($1)', [username]);
    return r.rowCount === 0;
  }

  const getMe = (user) => ownProfileDto(user.profile, user.email, config);

  async function updateMe(user, patch) {
    const sets = [];
    const params = [user.id];
    const add = (col, val) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };
    if (patch.displayName !== undefined) add('display_name', patch.displayName);
    if (patch.bio !== undefined) add('bio', patch.bio);
    if (patch.username !== undefined) add('username', patch.username);
    if (patch.showLastSeen !== undefined) add('show_last_seen', patch.showLastSeen);
    if (patch.showOnline !== undefined) add('show_online', patch.showOnline);
    if (patch.notificationSettings !== undefined) {
      add('notification_settings', JSON.stringify({ ...user.profile.notification_settings, ...patch.notificationSettings }));
    }
    if (patch.avatarMediaId !== undefined) {
      if (patch.avatarMediaId === null) {
        add('avatar_url', null);
        add('avatar_media_id', null);
      } else {
        const m = await db.query(
          `select * from media where id = $1 and owner_id = $2 and purpose = 'avatar' and status = 'ready'`,
          [patch.avatarMediaId, user.id],
        );
        if (!m.rows[0]) throw E.notFound('media_not_found', 'Avatar upload not found or not completed');
        add('avatar_url', mediaDto(m.rows[0], cloudinary).url);
        add('avatar_media_id', m.rows[0].id);
      }
    }
    if (!sets.length) throw E.badRequest('empty_update', 'No updatable fields were provided');
    try {
      const r = await db.query(`update profiles set ${sets.join(', ')}, updated_at = now() where id = $1 returning *`, params);
      return ownProfileDto(r.rows[0], user.email, config);
    } catch (err) {
      if (err.code === '23505') throw E.conflict('username_taken', 'That username is already taken');
      throw err;
    }
  }

  async function getById(viewerId, id) {
    const r = await db.query(
      `select p.* from profiles p where p.id = $1
         and not exists (select 1 from blocks b where b.blocker_id = p.id and b.blocked_id = $2)`,
      [id, viewerId],
    );
    if (!r.rows[0]) throw E.notFound('user_not_found', 'User not found');
    const friends = await getFriendSet(viewerId);
    return profileDto(r.rows[0], viewerId, friends, config);
  }

  async function search(viewerId, term) {
    const like = escapeLike(term.toLowerCase());
    const r = await db.query(
      `select p.* from profiles p
        where p.id <> $1
          and not exists (select 1 from blocks b where b.blocker_id = p.id and b.blocked_id = $1)
          and (lower(p.username) like $2 || '%' or lower(p.display_name) like '%' || $2 || '%')
        order by (lower(p.username) = $3) desc, p.username asc limit 20`,
      [viewerId, like, term.toLowerCase()],
    );
    if (!r.rows.length) return [];
    const ids = r.rows.map((x) => x.id);
    const rel = await db.query(
      `select id, requester_id, addressee_id, status from friendships
        where (requester_id = $1 and addressee_id = any($2)) or (addressee_id = $1 and requester_id = any($2))`,
      [viewerId, ids],
    );
    const blocked = await db.query('select blocked_id from blocks where blocker_id = $1 and blocked_id = any($2)', [viewerId, ids]);
    const blockedSet = new Set(blocked.rows.map((b) => b.blocked_id));
    const relMap = new Map(rel.rows.map((f) => [f.requester_id === viewerId ? f.addressee_id : f.requester_id, f]));
    const friends = await getFriendSet(viewerId);
    return r.rows.map((row) => {
      const f = relMap.get(row.id);
      let relationship = 'none';
      if (blockedSet.has(row.id)) relationship = 'blocked';
      else if (f?.status === 'accepted') relationship = 'friend';
      else if (f) relationship = f.requester_id === viewerId ? 'request_sent' : 'request_received';
      return { ...profileDto(row, viewerId, friends, config), relationship, requestId: f && f.status === 'pending' ? f.id : null };
    });
  }

  return { ensureProfile, usernameAvailable, getMe, updateMe, getById, search, getFriendSet, USERNAME_RE };
}

module.exports = { createUsers, USERNAME_RE };
