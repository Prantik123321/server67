// Main application shell: sidebar (chats / friends / find people), connection banner and the active conversation.
import { h, icon, iconButton, button, avatar, spinner, emptyState, errorState, toast, debounce, confirmDialog } from '../components/ui.js';
import * as fmt from '../services/format.js';
import { describeError } from '../services/api.js';
import { mountChat } from './chat.js';
import { openSettings, openNewGroup } from './dialogs.js';

export function mountShell(root, ctx) {
  const { api, store } = ctx;
  const offs = [];
  let tab = 'chats'; let query = ''; let chat = null; let findResults = null; let findError = null; let findLoading = false; let msgResults = null;
  const me = () => store.state.me;

  const meBox = h('div', { class: 'me', title: 'Profile & settings', onClick: () => openSettings(ctx) });
  const sideHead = h('div', { class: 'side-head' }, meBox, iconButton('users', 'New group', () => openNewGroup(ctx)), iconButton('settings', 'Settings', () => openSettings(ctx)));
  const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  const searchInput = h('input', { type: 'search', 'aria-label': 'Search' });
  const searchBox = h('div', { class: 'side-search' }, searchInput);
  const listEl = h('div', { class: 'list' });
  const sidebar = h('aside', { class: 'sidebar' }, sideHead, tabsEl, searchBox, listEl);
  const banner = h('div', { class: 'banner', hidden: true });
  const stage = h('div', { class: 'chat' });
  const main = h('main', { class: 'main' }, banner, stage);
  root.replaceChildren(h('div', { class: 'shell' }, sidebar, main));

  const welcome = () => h('div', { class: 'state' }, h('img', { src: '/assets/icons/logo.svg', width: 72, height: 72, alt: '' }), h('h3', {}, 'Welcome to NodeShare'), h('p', {}, 'Choose a conversation, or find a friend to start chatting.'));

  function renderMe() {
    meBox.replaceChildren(avatar({ id: me().id, name: me().displayName, url: me().avatarUrl, size: 38 }), h('div', { class: 'grow' }, h('strong', { class: 'ellipsis' }, me().displayName), h('div', { class: 'hint' }, `@${me().username}`)));
  }
  function renderTabs() {
    const unread = store.totalUnread(); const req = store.state.friends?.incoming?.length || 0;
    tabsEl.replaceChildren(...[['chats', 'Chats', 'chat', unread], ['friends', 'Friends', 'users', req], ['find', 'Find', 'search', 0]].map(([k, label, ic, n]) =>
      h('button', { class: `tab ${tab === k ? 'active' : ''}`, role: 'tab', 'aria-selected': String(tab === k), onClick: () => { tab = k; query = ''; searchInput.value = ''; findResults = null; msgResults = null; renderAll(); } }, icon(ic, 16), label, n ? h('span', { class: 'badge' }, n > 99 ? '99+' : n) : null)));
    searchInput.placeholder = tab === 'chats' ? 'Search chats and messages' : tab === 'find' ? 'Search people by name or username' : 'Filter friends';
  }

  const titleOf = (c) => fmt.conversationTitle(c, me().id);
  function convItem(c) {
    const other = c.type === 'direct' ? c.members.find((x) => x.userId !== me().id) : null;
    const live = other ? store.state.presence.get(other.userId) || other.profile : null;
    const last = c.lastMessage;
    const nameOf = (id) => (id === me().id ? 'You' : c.type === 'group' ? c.members.find((x) => x.userId === id)?.profile.displayName.split(' ')[0] : '');
    return h('div', { class: `item ${store.state.activeId === c.id ? 'active' : ''}`, role: 'button', tabindex: 0, onClick: () => openConversation(c.id), onKeydown: (e) => { if (e.key === 'Enter') openConversation(c.id); } },
      avatar({ id: other?.userId || c.id, name: titleOf(c), url: other ? other.profile.avatarUrl : c.avatarUrl, size: 46, online: live?.online === true ? true : null }),
      h('div', { class: 'meta' }, h('div', { class: 'top' }, h('strong', { class: 'ellipsis' }, titleOf(c)), h('span', { class: 'time' }, last ? fmt.formatTime(last.createdAt) : '')),
        h('div', { class: 'sub' }, h('span', { class: 'ellipsis' }, fmt.messagePreview(last, nameOf)), c.muted ? icon('bellOff', 14) : null, c.unreadCount ? h('span', { class: `badge ${c.muted ? 'muted' : ''}` }, c.unreadCount > 99 ? '99+' : c.unreadCount) : null)));
  }

  const runMsgSearch = debounce(async () => {
    const q = query.trim();
    if (tab !== 'chats' || q.length < 2) { msgResults = null; return renderList(); }
    try { msgResults = (await api.searchMessages(q)).messages; } catch { msgResults = null; }
    renderList();
  }, 400);

  function renderChats() {
    const q = query.trim().toLowerCase();
    const convs = store.sortedConversations().filter((c) => !q || titleOf(c).toLowerCase().includes(q));
    const nodes = convs.map(convItem);
    if (!store.state.conversations.size) return [emptyState('No conversations yet', 'Add a friend in the Find tab, then start chatting.', 'chat')];
    if (!convs.length && !msgResults?.length) nodes.push(emptyState('No matches', `No chats match "${query}"`, 'search'));
    if (msgResults?.length) {
      nodes.push(h('div', { class: 'section-title' }, 'Messages'));
      for (const m of msgResults) {
        const c = store.state.conversations.get(m.conversationId);
        if (!c) continue;
        nodes.push(h('div', { class: 'item', onClick: async () => { await openConversation(c.id); chat?.jumpTo(m.seq); } }, avatar({ id: c.id, name: titleOf(c), url: c.type === 'group' ? c.avatarUrl : c.members.find((x) => x.userId !== me().id)?.profile.avatarUrl, size: 36 }),
          h('div', { class: 'meta' }, h('div', { class: 'top' }, h('strong', { class: 'ellipsis' }, titleOf(c)), h('span', { class: 'time' }, fmt.dayLabel(m.createdAt))), h('div', { class: 'sub' }, h('span', { class: 'ellipsis' }, m.body)))));
      }
    }
    return nodes;
  }

  const guard = (fn, okMsg) => async () => { try { await fn(); if (okMsg) toast(okMsg, 'success'); } catch (e) { toast(describeError(e), 'error'); } };
  function personRow(profile, actions, sub) {
    return h('div', { class: 'item' }, avatar({ id: profile.id, name: profile.displayName, url: profile.avatarUrl, size: 42, online: profile.online === true ? true : null }),
      h('div', { class: 'meta' }, h('strong', { class: 'ellipsis' }, profile.displayName), h('div', { class: 'sub' }, h('span', { class: 'ellipsis' }, sub || `@${profile.username}`))), h('div', { class: 'actions' }, actions));
  }

  function renderFriends() {
    const f = store.state.friends;
    if (!f) return [spinner('Loading friends…')];
    const q = query.trim().toLowerCase(); const match = (p) => !q || p.displayName.toLowerCase().includes(q) || p.username.toLowerCase().includes(q);
    const out = [];
    if (f.incoming.length) {
      out.push(h('div', { class: 'section-title' }, `Friend requests (${f.incoming.length})`));
      f.incoming.forEach((r) => out.push(personRow(r.profile, [button('Accept', { variant: 'primary', onClick: guard(async () => { await api.acceptRequest(r.id); await ctx.refreshFriends(); }, 'Friend added') }), iconButton('close', 'Reject', guard(async () => { await api.rejectRequest(r.id); await ctx.refreshFriends(); }))])));
    }
    if (f.outgoing.length) {
      out.push(h('div', { class: 'section-title' }, 'Sent requests'));
      f.outgoing.forEach((r) => out.push(personRow(r.profile, [button('Cancel', { onClick: guard(async () => { await api.cancelRequest(r.id); await ctx.refreshFriends(); }) })], 'Pending')));
    }
    const friends = f.friends.filter((x) => match(x.profile));
    out.push(h('div', { class: 'section-title' }, `Friends (${f.friends.length})`));
    if (!friends.length) out.push(emptyState(f.friends.length ? 'No matches' : 'No friends yet', f.friends.length ? '' : 'Use the Find tab to search for people.', 'users'));
    friends.forEach((x) => { const live = store.state.presence.get(x.profile.id) || x.profile; out.push(personRow({ ...x.profile, online: live.online }, [iconButton('chat', 'Message', guard(() => startDirect(x.profile.id)))], fmt.presenceLabel(live) || `@${x.profile.username}`)); });
    if (f.blocked.length) {
      out.push(h('div', { class: 'section-title' }, 'Blocked'));
      f.blocked.forEach((b) => out.push(personRow(b.profile, [button('Unblock', { onClick: guard(async () => { await api.unblock(b.profile.id); await ctx.refreshFriends(); await runFind(); }, 'User unblocked') })])));
    }
    return out;
  }

  const runFind = debounce(async () => {
    const q = query.trim();
    findError = null;
    if (q.length < 2) { findResults = null; findLoading = false; return renderList(); }
    findLoading = true; renderList();
    try { findResults = (await api.searchUsers(q)).users; } catch (e) { findError = describeError(e); }
    findLoading = false; renderList();
  }, 300);
  const afterAction = async () => { await ctx.refreshFriends(); await runFind(); };

  function renderFind() {
    if (findLoading) return [spinner('Searching…')];
    if (findError) return [errorState(findError, () => runFind())];
    if (!findResults) return [emptyState('Find people', 'Type at least 2 characters of a name or username.', 'search')];
    if (!findResults.length) return [emptyState('No users found', `Nobody matches "${query}".`, 'search')];
    return findResults.map((u) => {
      const act = {
        none: [button('Add friend', { variant: 'primary', icon: 'plus', onClick: guard(async () => { await api.sendFriendRequest(u.id); await afterAction(); }, 'Friend request sent') })],
        request_sent: [button('Cancel request', { onClick: guard(async () => { await api.cancelRequest(u.requestId); await afterAction(); }) })],
        request_received: [button('Accept', { variant: 'primary', onClick: guard(async () => { await api.acceptRequest(u.requestId); await afterAction(); }, 'Friend added') }), iconButton('close', 'Reject', guard(async () => { await api.rejectRequest(u.requestId); await afterAction(); }))],
        friend: [button('Message', { icon: 'chat', onClick: guard(() => startDirect(u.id)) })],
        blocked: [button('Unblock', { onClick: guard(async () => { await api.unblock(u.id); await afterAction(); }) })],
      }[u.relationship];
      return personRow(u, act, u.relationship === 'friend' ? 'Friend' : `@${u.username}`);
    });
  }

  function renderList() {
    const nodes = tab === 'chats' ? renderChats() : tab === 'friends' ? renderFriends() : renderFind();
    const top = listEl.scrollTop;
    listEl.replaceChildren(...nodes);
    listEl.scrollTop = top;
  }
  function renderAll() { renderMe(); renderTabs(); renderList(); }

  async function startDirect(userId) {
    const { conversation } = await api.openDirect(userId);
    store.upsertConversations([conversation]);
    tab = 'chats'; query = ''; searchInput.value = '';
    renderTabs();
    await openConversation(conversation.id);
  }

  async function openConversation(id) {
    if (chat) { chat.destroy(); chat = null; }
    store.state.activeId = id;
    if (!id || !store.state.conversations.has(id)) { store.state.activeId = null; stage.replaceChildren(welcome()); renderList(); return; }
    chat = mountChat(stage, ctx, id);
    renderList();
  }

  searchInput.addEventListener('input', () => { query = searchInput.value; if (tab === 'find') runFind(); else if (tab === 'chats') { renderList(); runMsgSearch(); } else renderList(); });
  const rerenderLists = debounce(() => { renderTabs(); renderList(); }, 60);
  offs.push(store.on('conversations', () => { if (store.state.activeId && !store.state.conversations.has(store.state.activeId)) openConversation(null); rerenderLists(); }));
  offs.push(store.on('presence', rerenderLists));
  offs.push(store.on('friends', rerenderLists));
  offs.push(store.on('me', renderAll));
  offs.push(store.on('open', (id) => { tab = 'chats'; renderTabs(); openConversation(id); }));
  offs.push(store.on('friendsChanged', () => ctx.refreshFriends().catch(() => {})));
  offs.push(store.on('connection', (s) => {
    banner.hidden = s === 'online';
    banner.textContent = s === 'offline' ? 'You are offline. NodeShare will reconnect automatically.' : s === 'degraded' ? 'The server is having trouble. Retrying…' : '';
  }));

  stage.replaceChildren(welcome());
  renderAll();
  return { destroy() { offs.forEach((f) => f()); chat?.destroy(); runFind.cancel(); runMsgSearch.cancel(); rerenderLists.cancel(); } };
}
