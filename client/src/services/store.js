// Client-side state: conversations, messages (de-duplicated by id / clientId), presence, typing.

const MAX_PER_CONVERSATION = 1000;

export function createStore() {
  const listeners = new Map();
  const s = {
    me: null, conversations: new Map(), messages: new Map(), hasMore: new Map(), loaded: new Set(),
    presence: new Map(), typing: new Map(), friends: null, friendsVersion: null, cursor: null,
    connection: 'online', activeId: null, rules: null,
  };
  const on = (evt, fn) => {
    if (!listeners.has(evt)) listeners.set(evt, new Set());
    listeners.get(evt).add(fn);
    return () => listeners.get(evt).delete(fn);
  };
  const emit = (evt, data) => {
    for (const fn of [...(listeners.get(evt) || [])]) {
      try { fn(data); } catch (e) { console.error(`listener for ${evt} failed:`, e); }
    }
  };
  const cmp = (a, b) => {
    const as = a.seq ?? Infinity; const bs = b.seq ?? Infinity;
    if (as === Infinity && bs === Infinity) return (a.localAt || 0) - (b.localAt || 0);
    return as === bs ? 0 : as < bs ? -1 : 1;
  };

  function upsertMessages(list) {
    const fresh = []; const touched = new Set();
    for (const m of list) {
      let arr = s.messages.get(m.conversationId);
      if (!arr) { arr = []; s.messages.set(m.conversationId, arr); }
      let i = arr.findIndex((x) => x.id === m.id);
      if (i < 0 && m.clientId) i = arr.findIndex((x) => x.pending && x.clientId === m.clientId);
      if (i >= 0) arr[i] = m; else { arr.push(m); fresh.push(m); }
      touched.add(m.conversationId);
    }
    for (const cid of touched) {
      const arr = s.messages.get(cid);
      arr.sort(cmp);
      if (arr.length > MAX_PER_CONVERSATION) arr.splice(0, arr.length - MAX_PER_CONVERSATION);
      emit('messages', { conversationId: cid });
    }
    return fresh;
  }

  function removeMessage(conversationId, id) {
    const arr = s.messages.get(conversationId);
    if (!arr) return;
    const i = arr.findIndex((m) => m.id === id);
    if (i >= 0) { arr.splice(i, 1); emit('messages', { conversationId }); }
  }

  function upsertConversations(list) {
    for (const c of list) s.conversations.set(c.id, c);
    if (list.length) emit('conversations');
  }

  function removeConversationsNotIn(ids) {
    const keep = new Set(ids);
    let changed = false;
    for (const id of [...s.conversations.keys()]) {
      if (!keep.has(id)) { s.conversations.delete(id); s.messages.delete(id); s.loaded.delete(id); changed = true; }
    }
    if (changed) emit('conversations', { removed: true });
  }

  const sortedConversations = () =>
    [...s.conversations.values()].sort((a, b) => new Date(b.lastMessageAt || b.createdAt) - new Date(a.lastMessageAt || a.createdAt));
  const totalUnread = () => [...s.conversations.values()].reduce((n, c) => n + (c.muted ? 0 : c.unreadCount), 0);

  /** Applies a /v1/sync response. Returns incoming messages from other people that were not known before. */
  function applySync(res) {
    s.cursor = res.cursor;
    removeConversationsNotIn(res.conversationIds || []);
    upsertConversations(res.conversations || []);
    const fresh = upsertMessages(res.messages || []);
    s.typing = new Map();
    for (const t of res.typing || []) {
      if (!s.typing.has(t.conversationId)) s.typing.set(t.conversationId, new Set());
      s.typing.get(t.conversationId).add(t.userId);
    }
    emit('typing');
    for (const p of res.presence || []) s.presence.set(p.userId, p);
    emit('presence');
    if (s.friendsVersion !== null && res.friendsVersion !== s.friendsVersion) emit('friendsChanged');
    s.friendsVersion = res.friendsVersion;
    return fresh.filter((m) => m.senderId !== s.me?.id && m.type !== 'system' && !m.deletedAt);
  }

  /** Own message delivery state, derived only from real server-side receipts. */
  function statusOf(m) {
    if (m.pending) return m.failed ? 'failed' : 'sending';
    const conv = s.conversations.get(m.conversationId);
    if (!conv || m.seq == null) return 'sent';
    const others = conv.members.filter((x) => x.userId !== m.senderId);
    if (!others.length) return 'sent';
    if (others.every((x) => x.lastReadSeq >= m.seq)) return 'read';
    if (others.every((x) => x.lastDeliveredSeq >= m.seq)) return 'delivered';
    return 'sent';
  }

  function setConnection(state) {
    if (s.connection !== state) { s.connection = state; emit('connection', state); }
  }

  return { state: s, on, emit, upsertMessages, removeMessage, upsertConversations, removeConversationsNotIn, sortedConversations, totalUnread, applySync, statusOf, setConnection };
}
