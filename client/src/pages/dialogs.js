// Modal dialogs: media viewer/preview, forward, conversation & group info, settings, new group.
import { h, icon, button, iconButton, avatar, spinner, emptyState, errorState, toast, openModal, confirmDialog, popMenu } from '../components/ui.js';
import * as fmt from '../services/format.js';
import { describeError } from '../services/api.js';

const MAX_TEXT_PREVIEW = 200_000;

export async function openViewer(ctx, md) {
  const m = openModal({ title: md.name, width: 1100, className: 'viewer' });
  let objectUrl = null;
  m.onClose(() => { if (objectUrl) URL.revokeObjectURL(objectUrl); });
  if (md.kind === 'image') {
    m.body.append(h('img', { src: md.url, alt: md.name }));
    return;
  }
  m.body.append(spinner('Loading preview…'));
  try {
    const res = await fetch(md.url);
    if (!res.ok) throw new Error(`status ${res.status}`);
    if (md.mime === 'application/pdf') {
      objectUrl = URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: 'application/pdf' }));
      m.body.replaceChildren(h('iframe', { src: objectUrl, title: md.name }));
    } else if (fmt.isTextPreviewable(md.mime)) {
      const text = await res.text();
      m.body.replaceChildren(h('pre', {}, text.slice(0, MAX_TEXT_PREVIEW) + (text.length > MAX_TEXT_PREVIEW ? '\n… (preview truncated)' : '')));
    } else m.body.replaceChildren(emptyState('No preview available', 'Use Save to download this file.', 'file'));
  } catch {
    m.body.replaceChildren(errorState('The preview could not be loaded. Check your connection and try again.', () => { m.close(); openViewer(ctx, md); }));
  }
}

export function openForward(ctx, message) {
  const { store, api, me = store.state.me } = ctx;
  const m = openModal({ title: 'Forward message' });
  const chosen = new Set();
  const convs = store.sortedConversations();
  const sendBtn = button('Forward', { variant: 'primary', icon: 'forward', disabled: true });
  m.body.append(
    convs.length ? h('div', { class: 'check-list' }, convs.map((c) => h('label', {}, h('input', { type: 'checkbox', onChange: (e) => { e.target.checked ? chosen.add(c.id) : chosen.delete(c.id); sendBtn.disabled = chosen.size === 0 || chosen.size > 10; } }), avatar({ id: c.id, name: fmt.conversationTitle(c, me.id), url: c.type === 'group' ? c.avatarUrl : c.members.find((x) => x.userId !== me.id)?.profile.avatarUrl, size: 30 }), fmt.conversationTitle(c, me.id)))) : emptyState('No conversations', 'Start a conversation first.'),
    h('div', { class: 'hint' }, 'Select up to 10 conversations.'), h('div', { class: 'row end gap' }, sendBtn));
  sendBtn.addEventListener('click', async () => {
    sendBtn.disabled = true;
    try { await api.forward(message.id, [...chosen]); toast(`Forwarded to ${chosen.size} conversation${chosen.size > 1 ? 's' : ''}`, 'success'); m.close(); ctx.sync.poke(); } catch (e) { toast(describeError(e), 'error'); sendBtn.disabled = false; }
  });
}

function switchRow(label, checked, onChange, hint) {
  return h('label', { class: 'switch' }, h('span', {}, label, hint ? h('div', { class: 'hint' }, hint) : null), h('input', { type: 'checkbox', checked, onChange: (e) => onChange(e.target.checked, e.target) }));
}
const friendList = (ctx) => ctx.store.state.friends?.friends || [];

async function pickAndUpload(ctx, purpose, conversationId) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true });
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) return resolve(null);
      try { resolve(await ctx.uploader.upload({ file, purpose, conversationId })); } catch (e) { toast(e.message || 'Upload failed', 'error'); resolve(null); }
    });
    input.addEventListener('cancel', () => resolve(null));
    document.body.append(input); input.click(); setTimeout(() => input.remove(), 60000);
  });
}

export function openConversationInfo(ctx, convId) {
  const { store, api } = ctx; const me = store.state.me;
  const m = openModal({ title: '', width: 480 });
  const off = store.on('conversations', () => render());
  m.onClose(off);
  const conv = () => store.state.conversations.get(convId);
  const apply = (c) => { if (c) store.upsertConversations([c]); };
  const act = async (fn, okMsg) => { try { await fn(); if (okMsg) toast(okMsg, 'success'); } catch (e) { toast(describeError(e), 'error'); } };

  function muteRow(c) {
    return switchRow('Mute notifications', c.muted, (v, el) => act(async () => { await api.setMuted(convId, v); c.muted = v; store.emit('conversations'); }).catch(() => { el.checked = !v; }));
  }

  function renderDirect(c) {
    const other = c.members.find((x) => x.userId !== me.id); const p = store.state.presence.get(other.userId) || other.profile;
    m.body.replaceChildren(
      h('div', { class: 'profile-head' }, avatar({ id: other.userId, name: other.profile.displayName, url: other.profile.avatarUrl, size: 84, online: p.online === true ? true : null }),
        h('h2', {}, other.profile.displayName), h('div', { class: 'muted' }, `@${other.profile.username}`), h('div', { class: 'muted' }, fmt.presenceLabel(p)), other.profile.bio ? h('p', {}, other.profile.bio) : null),
      muteRow(c),
      h('div', { class: 'row gap end' },
        button('Remove friend', { icon: 'user', onClick: async () => { if (await confirmDialog(`Remove ${other.profile.displayName} from your friends? You will not be able to message each other.`, { confirmLabel: 'Remove', danger: true })) act(async () => { await api.removeFriend(other.userId); await ctx.refreshFriends(); m.close(); }, 'Friend removed'); } }),
        button('Block', { variant: 'danger', icon: 'block', onClick: async () => { if (await confirmDialog(`Block ${other.profile.displayName}? They will no longer be able to contact you or find you.`, { confirmLabel: 'Block', danger: true })) act(async () => { await api.block(other.userId); await ctx.refreshFriends(); m.close(); }, 'User blocked'); } })));
  }

  function renderGroup(c) {
    const admin = c.role === 'admin';
    const titleInput = h('input', { type: 'text', value: c.title || '', maxlength: 60, disabled: !admin, 'aria-label': 'Group name' });
    const members = c.members.map((x) => {
      const isMe = x.userId === me.id; const live = store.state.presence.get(x.userId) || x.profile;
      return h('div', { class: 'member' }, avatar({ id: x.userId, name: x.profile.displayName, url: x.profile.avatarUrl, size: 36, online: live.online === true ? true : null }),
        h('div', { class: 'grow' }, h('div', {}, isMe ? 'You' : x.profile.displayName, ' ', x.role === 'admin' ? h('span', { class: 'tag' }, 'admin') : null), h('div', { class: 'hint' }, `@${x.profile.username}`)),
        admin && !isMe ? iconButton('more', 'Member actions', (e) => popMenu(e.currentTarget, [
          { label: x.role === 'admin' ? 'Remove admin rights' : 'Make admin', icon: 'user', onClick: () => act(async () => apply((await api.setRole(convId, x.userId, x.role === 'admin' ? 'member' : 'admin')).conversation)) },
          x.role !== 'admin' ? { label: 'Remove from group', icon: 'trash', danger: true, onClick: () => act(async () => { await api.removeMember(convId, x.userId); apply(await api.getConversation(convId).then((r) => r.conversation)); }) } : null])) : null);
    });
    m.body.replaceChildren(
      h('div', { class: 'profile-head' }, avatar({ id: c.id, name: c.title || 'Group', url: c.avatarUrl, size: 84 }),
        admin ? h('div', { class: 'row gap' }, button('Change picture', { size: 'sm', icon: 'attach', onClick: async () => { const media = await pickAndUpload(ctx, 'group_avatar', convId); if (media) act(async () => apply((await api.updateConversation(convId, { avatarMediaId: media.id })).conversation), 'Group picture updated'); } }),
          c.avatarUrl ? button('Remove', { onClick: () => act(async () => apply((await api.updateConversation(convId, { avatarMediaId: null })).conversation)) }) : null) : null),
      h('label', { class: 'field' }, h('span', {}, 'Group name'), h('div', { class: 'row gap' }, titleInput, admin ? button('Save', { variant: 'primary', onClick: () => { const t = titleInput.value.trim(); if (t && t !== c.title) act(async () => apply((await api.updateConversation(convId, { title: t })).conversation), 'Group renamed'); } }) : null)),
      muteRow(c),
      h('div', { class: 'section-title' }, `${c.members.length} members`), h('div', {}, members),
      h('div', { class: 'row gap end' },
        admin ? button('Add members', { icon: 'plus', onClick: () => addMembersDialog(c) }) : null,
        button('Leave group', { variant: 'danger', icon: 'logout', onClick: async () => { if (await confirmDialog('You will stop receiving messages from this group.', { confirmLabel: 'Leave', danger: true, title: 'Leave group?' })) act(async () => { await api.removeMember(convId, me.id); store.removeConversationsNotIn([...store.state.conversations.keys()].filter((id) => id !== convId)); store.emit('open', null); m.close(); }); } })));
  }

  function addMembersDialog(c) {
    const inGroup = new Set(c.members.map((x) => x.userId));
    const candidates = friendList(ctx).filter((f) => !inGroup.has(f.profile.id));
    const d = openModal({ title: 'Add members', width: 420 });
    const chosen = new Set();
    const go = button('Add', { variant: 'primary', disabled: true });
    d.body.append(candidates.length ? h('div', { class: 'check-list' }, candidates.map((f) => h('label', {}, h('input', { type: 'checkbox', onChange: (e) => { e.target.checked ? chosen.add(f.profile.id) : chosen.delete(f.profile.id); go.disabled = !chosen.size; } }), avatar({ id: f.profile.id, name: f.profile.displayName, url: f.profile.avatarUrl, size: 30 }), f.profile.displayName))) : emptyState('No friends to add', 'All your friends are already in this group.', 'users'), h('div', { class: 'row end' }, go));
    go.addEventListener('click', async () => {
      go.disabled = true;
      try { let last; for (const id of chosen) last = (await api.addMember(convId, id)).conversation; apply(last); d.close(); } catch (e) { toast(describeError(e), 'error'); go.disabled = false; }
    });
  }

  function render() {
    const c = conv();
    if (!c) { m.close(); return; }
    m.el.setAttribute('aria-label', c.type === 'group' ? 'Group info' : 'Contact info');
    if (c.type === 'group') renderGroup(c); else renderDirect(c);
  }
  render();
}

export function openNewGroup(ctx) {
  const { api, store } = ctx;
  const m = openModal({ title: 'New group', width: 440 });
  const title = h('input', { type: 'text', maxlength: 60, placeholder: 'Group name', 'aria-label': 'Group name' });
  const chosen = new Set(); const friends = friendList(ctx);
  const go = button('Create group', { variant: 'primary', icon: 'users' });
  m.body.append(h('label', { class: 'field' }, h('span', {}, 'Name'), title),
    h('div', { class: 'muted' }, 'Add friends'),
    friends.length ? h('div', { class: 'check-list' }, friends.map((f) => h('label', {}, h('input', { type: 'checkbox', onChange: (e) => { e.target.checked ? chosen.add(f.profile.id) : chosen.delete(f.profile.id); } }), avatar({ id: f.profile.id, name: f.profile.displayName, url: f.profile.avatarUrl, size: 30 }), f.profile.displayName))) : emptyState('No friends yet', 'Add friends first, then create a group with them.', 'users'),
    h('div', { class: 'row end' }, go));
  go.addEventListener('click', async () => {
    const t = title.value.trim();
    if (!t) { toast('Enter a group name', 'error'); title.focus(); return; }
    go.disabled = true;
    try { const { conversation } = await api.createGroup(t, [...chosen]); store.upsertConversations([conversation]); m.close(); store.emit('open', conversation.id); } catch (e) { toast(describeError(e), 'error'); go.disabled = false; }
  });
  setTimeout(() => title.focus(), 0);
}

export function openSettings(ctx) {
  const { api, store, cfg } = ctx;
  const m = openModal({ title: 'Settings', width: 520 });
  const body = h('div');
  let tab = 'profile';
  const me = () => store.state.me;
  const save = async (patch, okMsg) => {
    try { store.state.me = (await api.updateMe(patch)).user; store.emit('me'); if (okMsg) toast(okMsg, 'success'); return true; } catch (e) { toast(describeError(e), 'error'); return false; }
  };
  const tabs = h('div', { class: 'seg' });
  const views = {
    profile() {
      const name = h('input', { type: 'text', value: me().displayName, maxlength: 50 }); const user = h('input', { type: 'text', value: me().username, maxlength: 24 }); const bio = h('textarea', { rows: 3, maxlength: 280 }, me().bio);
      bio.value = me().bio;
      return [h('div', { class: 'profile-head' }, avatar({ id: me().id, name: me().displayName, url: me().avatarUrl, size: 84 }), h('div', { class: 'row gap' },
        button('Change picture', { icon: 'attach', onClick: async () => { const media = await pickAndUpload(ctx, 'avatar'); if (media && await save({ avatarMediaId: media.id }, 'Profile picture updated')) render(); } }),
        me().avatarUrl ? button('Remove', { onClick: async () => { if (await save({ avatarMediaId: null }, 'Picture removed')) render(); } }) : null)),
      h('label', { class: 'field' }, h('span', {}, 'Display name'), name), h('label', { class: 'field' }, h('span', {}, 'Username'), user), h('label', { class: 'field' }, h('span', {}, 'Bio'), bio),
      h('div', { class: 'row end' }, button('Save profile', { variant: 'primary', onClick: async () => {
        const patch = {};
        if (name.value.trim() && name.value.trim() !== me().displayName) patch.displayName = name.value.trim();
        if (user.value.trim() !== me().username) patch.username = user.value.trim();
        if (bio.value !== me().bio) patch.bio = bio.value;
        if (!Object.keys(patch).length) { toast('Nothing to save', 'info'); return; }
        await save(patch, 'Profile saved');
      } }))];
    },
    privacy() {
      const sel = h('select', { onChange: () => save({ showLastSeen: sel.value }, 'Privacy updated') }, [['everyone', 'Everyone'], ['friends', 'Friends only'], ['nobody', 'Nobody']].map(([v, l]) => h('option', { value: v, selected: me().showLastSeen === v }, l)));
      return [h('label', { class: 'field' }, h('span', {}, 'Who can see my last seen'), sel),
        switchRow('Show when I am online', me().showOnline, (v, el) => save({ showOnline: v }).then((ok) => { if (!ok) el.checked = !v; }), 'When off, other people cannot see whether you are online.')];
    },
    notifications() {
      const n = me().notificationSettings;
      const row = (key, label, hint) => switchRow(label, n[key] !== false, (v, el) => save({ notificationSettings: { [key]: v } }).then((ok) => { if (!ok) el.checked = !v; }), hint);
      return [row('desktop', 'Desktop notifications', 'Shown when NodeShare is not focused'), row('sound', 'Notification sounds'), row('preview', 'Show message preview', 'Off: notifications say "New message"'), row('groups', 'Group notifications'),
        h('div', { class: 'row gap' }, button('Test message sound', { onClick: () => new Audio('/assets/sounds/message.wav').play().catch(() => toast('Could not play sound', 'error')) }), button('Test group sound', { onClick: () => new Audio('/assets/sounds/notification.wav').play().catch(() => toast('Could not play sound', 'error')) })),
        h('div', { class: 'hint' }, 'Per-conversation muting is available in each conversation\'s info panel.')];
    },
    account() {
      return [h('p', {}, h('span', { class: 'muted' }, 'Signed in as '), me().email), h('p', {}, h('span', { class: 'muted' }, 'Server '), cfg.apiBaseUrl), h('p', {}, h('span', { class: 'muted' }, 'Version '), cfg.version),
        cfg.canPersistSession ? null : h('div', { class: 'notice error' }, 'Secure storage is unavailable on this system, so you will need to sign in again after closing the app.'),
        h('div', { class: 'row end' }, button('Sign out', { variant: 'danger', icon: 'logout', onClick: () => { m.close(); ctx.signOut(); } }))];
    },
  };
  function render() {
    tabs.replaceChildren(...[['profile', 'Profile'], ['privacy', 'Privacy'], ['notifications', 'Alerts'], ['account', 'Account']].map(([k, l]) => button(l, { onClick: () => { tab = k; render(); } })).map((b, i) => { b.classList.toggle('on', ['profile', 'privacy', 'notifications', 'account'][i] === tab); return b; }));
    body.replaceChildren(...views[tab]());
  }
  m.body.append(tabs, body);
  render();
}
