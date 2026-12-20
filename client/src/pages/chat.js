// Conversation view: keyed incremental rendering, pagination, media, reactions, replies, edit/delete, composer, voice notes.
import { h, icon, iconButton, button, avatar, spinner, emptyState, errorState, toast, popMenu, confirmDialog, debounce, EMOJIS, QUICK_REACTIONS, linkify } from '../components/ui.js';
import * as fmt from '../services/format.js';
import { describeError } from '../services/api.js';
import { openViewer, openForward, openConversationInfo } from './dialogs.js';

const drafts = new Map();
const STATUS_TEXT = { sending: 'Sending…', failed: 'Failed to send', sent: 'Sent', delivered: 'Delivered', read: 'Read' };

/** Optimistic sending with retry. The clientId makes retries idempotent on the server (no duplicate messages). */
export function createOutbox({ api, store, notifier, sync }) {
  async function deliver(local) {
    local.failed = false;
    delete local.error;
    store.upsertMessages([local]);
    try {
      const r = await api.sendMessage(local.conversationId, { body: local.body || undefined, replyToId: local.replyTo?.id, mediaId: local.mediaId, clientId: local.clientId });
      store.upsertMessages([r.message]);
      notifier.sent();
      sync.poke();
    } catch (e) {
      local.failed = true;
      local.error = describeError(e);
      local.retryable = Boolean(e.isNetwork || e.status >= 500 || e.status === 429);
      store.upsertMessages([local]);
      if (!local.retryable) toast(local.error, 'error');
    }
  }
  return {
    send({ conversationId, body = '', replyTo = null, media = null }) {
      const clientId = crypto.randomUUID();
      const local = {
        id: `local:${clientId}`, clientId, pending: true, failed: false, conversationId, senderId: store.state.me.id, seq: null,
        type: media ? media.kind : 'text', body, mediaId: media?.id || null,
        media: media ? { id: media.id, kind: media.kind, name: media.name, bytes: media.bytes, url: null } : null,
        replyTo: replyTo ? { id: replyTo.id, senderId: replyTo.senderId, type: replyTo.type, deleted: false, body: (replyTo.body || '').slice(0, 140) } : null,
        reactions: [], forwarded: false, localAt: Date.now(), createdAt: new Date().toISOString(), updatedAt: null,
      };
      store.upsertMessages([local]);
      return deliver(local);
    },
    retry: (local) => deliver(local),
    discard: (local) => store.removeMessage(local.conversationId, local.id),
    retryAll() {
      for (const arr of store.state.messages.values()) for (const m of arr) if (m.pending && m.failed && m.retryable) deliver(m);
    },
  };
}

export function mountChat(container, ctx, convId) {
  const { api, store, outbox, bridge } = ctx;
  const me = store.state.me;
  const offs = [];
  const rows = new Map();
  let destroyed = false; let loadingOlder = false; let initialError = null; let loadingInitial = false; let marking = false;
  const conv = () => store.state.conversations.get(convId);
  const msgsOf = () => store.state.messages.get(convId) || [];

  // ----- header
  const headAvatar = h('div'); const titleEl = h('strong', { class: 'ellipsis' }); const subEl = h('div', { class: 'sub ellipsis' });
  const searchBar = h('div', { class: 'banner-in', hidden: true });
  const searchInput = h('input', { type: 'search', placeholder: 'Search in this conversation…' }); const searchResults = h('div', { class: 'list', hidden: true });
  searchResults.style.maxHeight = '240px';
  const head = h('div', { class: 'chat-head' }, headAvatar, h('div', { class: 'title', onClick: () => openConversationInfo(ctx, convId) }, titleEl, subEl),
    iconButton('search', 'Search messages', () => { searchBar.hidden = !searchBar.hidden; searchResults.hidden = searchBar.hidden; if (!searchBar.hidden) searchInput.focus(); }),
    iconButton('info', 'Conversation info', () => openConversationInfo(ctx, convId)));
  searchBar.append(icon('search', 16), searchInput, iconButton('close', 'Close search', () => { searchBar.hidden = true; searchResults.hidden = true; }));

  function renderHeader() {
    const c = conv();
    if (!c) return;
    const other = c.type === 'direct' ? c.members.find((m) => m.userId !== me.id) : null;
    const live = other ? store.state.presence.get(other.userId) || other.profile : null;
    headAvatar.replaceChildren(avatar({ id: other?.userId || c.id, name: fmt.conversationTitle(c, me.id), url: other ? other.profile.avatarUrl : c.avatarUrl, size: 40, online: live?.online === true ? true : null }));
    titleEl.textContent = fmt.conversationTitle(c, me.id);
    const typers = [...(store.state.typing.get(convId) || [])].filter((id) => id !== me.id).map((id) => c.members.find((m) => m.userId === id)?.profile.displayName).filter(Boolean);
    subEl.classList.toggle('typing', typers.length > 0);
    subEl.textContent = typers.length ? `${typers.join(', ')} ${typers.length > 1 ? 'are' : 'is'} typing…` : other ? fmt.presenceLabel(live) : `${c.members.length} members`;
  }

  const runSearch = debounce(async () => {
    const q = searchInput.value.trim();
    if (q.length < 2) { searchResults.replaceChildren(); return; }
    searchResults.replaceChildren(spinner());
    try {
      const { messages } = await api.searchMessages(q, convId);
      const rowFor = (m) => {
        const who = conv()?.members.find((x) => x.userId === m.senderId)?.profile.displayName || '';
        return h('div', { class: 'item', onClick: () => jumpTo(m.seq) },
          h('div', { class: 'meta' },
            h('div', { class: 'top' }, h('strong', {}, who), h('span', { class: 'time' }, `${fmt.dayLabel(m.createdAt)} ${fmt.formatTime(m.createdAt)}`)),
            h('div', { class: 'sub' }, h('span', { class: 'ellipsis' }, m.body))));
      };
      searchResults.replaceChildren(...(messages.length ? messages.map(rowFor) : [emptyState('No matches', `Nothing found for "${q}"`, 'search')]));
    } catch (e) { searchResults.replaceChildren(errorState(describeError(e), runSearch)); }
  }, 350);
  searchInput.addEventListener('input', runSearch);

  // ----- message list
  const list = h('div', { class: 'messages' });
  const jumpBtn = h('button', { class: 'btn btn-primary jump', hidden: true, onClick: () => { scrollBottom(); } }, icon('down', 16), 'New messages');
  const placeholder = h('div', { class: 'state' });
  const scrollBottom = () => { list.scrollTop = list.scrollHeight; jumpBtn.hidden = true; };
  const nearBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 140;

  function replyBlock(r, mine) {
    const name = r.senderId === me.id ? 'You' : conv()?.members.find((x) => x.userId === r.senderId)?.profile.displayName || 'Member';
    const text = r.deleted ? 'Message deleted' : r.body || fmt.messagePreview({ type: r.type, body: '' });
    return h('div', { class: 'reply', onClick: () => { const t = msgsOf().find((x) => x.id === r.id); if (t) jumpTo(t.seq); } }, h('b', {}, name), h('span', { class: 'ellipsis' }, text));
  }

  function missingMedia(m, retry) {
    return h('div', { class: 'media-missing' }, icon('file', 18), m.pending ? `${m.media?.name || 'Media'} — sending…` : 'Media unavailable', retry ? button('Retry', { variant: 'ghost', icon: 'retry', onClick: retry }) : null);
  }

  function mediaBlock(m) {
    const md = m.media;
    if (!md || !md.url) return missingMedia(m);
    const refresh = async (node) => {
      try {
        const fresh = (await api.getMedia(md.id)).media;
        Object.assign(md, fresh);
        node.replaceWith(mediaBlock(m));
      } catch (e) { toast(describeError(e), 'error'); }
    };
    const withFallback = (el) => { el.addEventListener('error', () => el.replaceWith(missingMedia(m, () => refresh(el))), { once: true }); return el; };
    if (md.kind === 'image') return withFallback(h('img', { class: 'media-img', src: md.thumbUrl || md.url, alt: md.name, loading: 'lazy', decoding: 'async', width: md.width ? Math.min(320, md.width) : undefined, onClick: () => openViewer(ctx, md) }));
    if (md.kind === 'video') return withFallback(h('video', { class: 'media-video', src: md.url, controls: true, preload: 'metadata', playsinline: true }));
    if (md.kind === 'audio' || md.kind === 'voice') {
      return h('div', {}, h('div', { class: 'fwd' }, md.kind === 'voice' ? `Voice message${md.duration ? ` · ${fmt.formatDuration(md.duration)}` : ''}` : md.name), withFallback(h('audio', { src: md.url, controls: true, preload: 'none' })));
    }
    return h('div', { class: 'doc' }, icon('file', 28), h('div', { class: 'meta' }, h('div', { class: 'ellipsis' }, md.name), h('div', { class: 'sub' }, fmt.formatBytes(md.bytes))),
      (md.mime === 'application/pdf' || fmt.isTextPreviewable(md.mime)) ? iconButton('play', 'Preview', () => openViewer(ctx, md)) : null, iconButton('download', 'Save', () => saveFile(md)));
  }

  async function saveFile(md) {
    try {
      const res = await fetch(md.url);
      if (!res.ok) throw new Error(`status ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      const a = h('a', { href: url, download: md.name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch { toast('Could not download the file. Check your connection and try again.', 'error'); }
  }

  async function toggleReaction(m, emoji) {
    const mineAlready = m.reactions.find((r) => r.emoji === emoji)?.userIds.includes(me.id);
    try {
      const r = mineAlready ? await api.unreact(m.id, emoji) : await api.react(m.id, emoji);
      store.upsertMessages([r.message]);
    } catch (e) { toast(describeError(e), 'error'); }
  }

  function messageMenu(m, anchor) {
    const mine = m.senderId === me.id;
    popMenu(anchor, [
      { label: 'Reply', icon: 'reply', onClick: () => composerApi.reply(m) },
      { label: 'Forward', icon: 'forward', onClick: () => openForward(ctx, m) },
      m.body ? { label: 'Copy text', icon: 'copy', onClick: () => navigator.clipboard.writeText(m.body).then(() => toast('Copied', 'success', 1500), () => toast('Copy failed', 'error')) } : null,
      mine && m.type === 'text' ? { label: 'Edit', icon: 'edit', onClick: () => composerApi.edit(m) } : null,
      { label: 'Delete for me', icon: 'trash', onClick: async () => { try { await api.deleteMessage(m.id, 'me'); store.removeMessage(convId, m.id); } catch (e) { toast(describeError(e), 'error'); } } },
      mine ? { label: 'Delete for everyone', icon: 'trash', danger: true, onClick: async () => {
        if (!(await confirmDialog('This message will be removed for everyone in the conversation.', { confirmLabel: 'Delete', danger: true, title: 'Delete for everyone?' }))) return;
        try { await api.deleteMessage(m.id, 'everyone'); store.upsertMessages([{ ...m, body: '', media: null, reactions: [], deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }]); } catch (e) { toast(describeError(e), 'error'); }
      } } : null,
    ]);
  }

  function buildMessage(m) {
    if (m.type === 'system') return h('div', { class: 'sys' }, m.body);
    const c = conv();
    const mine = m.senderId === me.id;
    const group = c.type === 'group';
    const sender = c.members.find((x) => x.userId === m.senderId)?.profile;
    const deleted = Boolean(m.deletedAt);
    const bubble = h('div', { class: 'bubble' });
    if (!mine && group) { const s = h('div', { class: 'sender' }, sender?.displayName || 'Former member'); s.style.color = `hsl(${fmt.hueOf(m.senderId || '')} 70% 72%)`; bubble.append(s); }
    if (!deleted && m.forwarded) bubble.append(h('div', { class: 'fwd' }, 'Forwarded'));
    if (!deleted && m.replyTo) bubble.append(replyBlock(m.replyTo, mine));
    if (deleted) bubble.append(h('div', { class: 'body deleted' }, mine ? 'You deleted this message' : 'This message was deleted'));
    else {
      if (m.type !== 'text') bubble.append(mediaBlock(m));
      if (m.body) bubble.append(h('div', { class: 'body' }, linkify(m.body, bridge?.openExternal)));
    }
    const status = mine ? store.statusOf(m) : null;
    bubble.append(h('div', { class: 'foot' },
      m.editedAt && !deleted ? h('span', {}, 'edited') : null,
      h('span', {}, m.pending ? '' : fmt.formatTime(m.createdAt)),
      status ? h('span', { class: `tick ${status}`, title: STATUS_TEXT[status] }, status === 'sending' ? '…' : status === 'failed' ? icon('warn', 14) : icon(status === 'sent' ? 'check' : 'check2', 14)) : null));
    if (m.failed) bubble.append(h('div', { class: 'foot' }, h('span', { class: 'tick failed' }, m.error || 'Failed to send'), button('Retry', { variant: 'ghost', icon: 'retry', onClick: () => outbox.retry(m) }), button('Discard', { variant: 'ghost', onClick: () => outbox.discard(m) })));
    if (m.reactions?.length) bubble.append(h('div', { class: 'reactions' }, m.reactions.map((r) => h('button', { class: `chip ${r.userIds.includes(me.id) ? 'mine' : ''}`, type: 'button', title: r.userIds.map((id) => (id === me.id ? 'You' : c.members.find((x) => x.userId === id)?.profile.displayName || '')).join(', '), onClick: () => toggleReaction(m, r.emoji) }, `${r.emoji} ${r.userIds.length}`))));
    if (!deleted && !m.pending) {
      const reactBtn = iconButton('smile', 'React', (e) => popMenu(e.currentTarget, QUICK_REACTIONS.map((em) => ({ label: em, onClick: () => toggleReaction(m, em) }))));
      bubble.append(h('div', { class: 'hover-actions' }, reactBtn, iconButton('reply', 'Reply', () => composerApi.reply(m)), iconButton('more', 'More', (e) => messageMenu(m, e.currentTarget))));
    }
    return h('div', { class: `msg ${mine ? 'mine' : ''} ${m.pending ? 'pending' : ''} ${m.failed ? 'failed' : ''}`, dataset: { id: m.id } },
      !mine && group ? avatar({ id: m.senderId, name: sender?.displayName || '?', url: sender?.avatarUrl, size: 30 }) : null, bubble);
  }

  const keyOf = (m) => (m.clientId ? `c:${m.clientId}` : m.id);
  function render({ forceBottom = false } = {}) {
    if (destroyed || !conv()) return;
    const msgs = msgsOf();
    const stick = forceBottom || nearBottom();
    const lastBefore = list.lastElementChild;
    if (!msgs.length) {
      for (const r of rows.values()) r.el.remove();
      rows.clear();
      placeholder.replaceChildren(...(initialError ? [errorState(initialError, loadInitial)] : loadingInitial || !store.state.loaded.has(convId) ? [spinner('Loading messages…')] : [emptyState('No messages yet', 'Say hello to start the conversation.')]));
      if (!placeholder.isConnected) list.append(placeholder);
      return;
    }
    placeholder.remove();
    const items = [];
    if (store.state.hasMore.get(convId)) items.push({ key: 'older', sig: `older${loadingOlder}`, build: () => h('div', { class: 'load-older' }, button(loadingOlder ? 'Loading…' : 'Load earlier messages', { variant: 'ghost', disabled: loadingOlder, onClick: loadOlder })) });
    let lastDay = null;
    for (const m of msgs) {
      const day = new Date(m.createdAt).toDateString();
      if (day !== lastDay) { lastDay = day; items.push({ key: `day:${day}`, sig: fmt.dayLabel(m.createdAt), build: () => h('div', { class: 'day' }, fmt.dayLabel(m.createdAt)) }); }
      const status = m.senderId === me.id ? store.statusOf(m) : '';
      items.push({ key: keyOf(m), sig: [m.id, m.updatedAt, m.pending, m.failed, m.error, status, JSON.stringify(m.reactions), m.deletedAt, m.media?.url, conv().members.length].join('|'), build: () => buildMessage(m) });
    }
    const seen = new Set(); let prev = null;
    for (const it of items) {
      seen.add(it.key);
      let rec = rows.get(it.key);
      if (!rec || rec.sig !== it.sig) {
        const el = it.build();
        if (rec) rec.el.replaceWith(el);
        rec = { el, sig: it.sig };
        rows.set(it.key, rec);
      }
      if (rec.el.parentNode !== list || rec.el.previousSibling !== prev) list.insertBefore(rec.el, prev ? prev.nextSibling : list.firstChild);
      prev = rec.el;
    }
    for (const [k, rec] of rows) if (!seen.has(k)) { rec.el.remove(); rows.delete(k); }
    if (stick) scrollBottom();
    else if (list.lastElementChild !== lastBefore) jumpBtn.hidden = false;
  }

  async function loadInitial() {
    loadingInitial = true; initialError = null; render();
    try {
      const r = await api.messages(convId, { limit: 50 });
      store.upsertMessages(r.messages);
      if (!store.state.loaded.has(convId)) store.state.hasMore.set(convId, r.hasMore);
      store.state.loaded.add(convId);
    } catch (e) { initialError = describeError(e); }
    loadingInitial = false;
    render({ forceBottom: true });
    maybeMarkRead();
  }

  async function loadOlder() {
    if (loadingOlder || !store.state.hasMore.get(convId)) return;
    const first = msgsOf().find((m) => m.seq != null);
    if (!first) return;
    loadingOlder = true; render();
    const prevHeight = list.scrollHeight;
    try {
      const r = await api.messages(convId, { before: first.seq, limit: 50 });
      store.upsertMessages(r.messages);
      store.state.hasMore.set(convId, r.hasMore);
    } catch (e) { toast(describeError(e), 'error'); }
    loadingOlder = false;
    render();
    list.scrollTop += list.scrollHeight - prevHeight;
  }
  list.addEventListener('scroll', () => { if (list.scrollTop < 60) loadOlder(); if (nearBottom()) jumpBtn.hidden = true; }, { passive: true });

  async function jumpTo(seq) {
    for (let i = 0; i < 20; i++) {
      const first = msgsOf().find((m) => m.seq != null);
      if (!first || first.seq <= seq || !store.state.hasMore.get(convId)) break;
      await loadOlder();
    }
    const target = msgsOf().find((m) => m.seq === seq);
    const el = target && rows.get(keyOf(target))?.el;
    if (!el) { toast('That message is no longer available', 'error'); return; }
    el.scrollIntoView({ block: 'center' });
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 1500);
  }

  function maybeMarkRead() {
    const c = conv();
    if (!c || marking || destroyed || document.hidden || !document.hasFocus()) return;
    const latest = msgsOf().filter((m) => m.senderId !== me.id && m.seq != null).at(-1)?.seq || 0;
    const mine = c.members.find((m) => m.userId === me.id);
    if (!mine || (mine.lastReadSeq >= latest && c.unreadCount === 0)) return;
    marking = true;
    const prev = { seq: mine.lastReadSeq, unread: c.unreadCount };
    mine.lastReadSeq = Math.max(mine.lastReadSeq, latest); c.unreadCount = 0; store.emit('conversations');
    api.markRead(convId).catch(() => { mine.lastReadSeq = prev.seq; c.unreadCount = prev.unread; }).finally(() => { marking = false; });
  }

  // ----- composer
  let replyTo = null; let editing = null; const uploads = []; let recorder = null;
  const ta = h('textarea', { rows: 1, placeholder: 'Write a message…', 'aria-label': 'Message' });
  const bannerIn = h('div', { class: 'banner-in', hidden: true }); const uploadsEl = h('div', { class: 'uploads', hidden: true });
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true });
  const emojiPop = h('div', { class: 'pop', hidden: true }, EMOJIS.map((e) => h('button', { type: 'button', onClick: () => { ta.setRangeText(e, ta.selectionStart, ta.selectionEnd, 'end'); ta.focus(); emojiPop.hidden = true; } }, e)));
  const sendBtn = iconButton('send', 'Send message', () => doSend(), 'active'); const micBtn = iconButton('mic', 'Record voice message', () => startRecording());
  const recBar = h('div', { class: 'recording', hidden: true }); const recTime = h('span', {}); recBar.append(h('span', { class: 'rec-dot' }), 'Recording', recTime, h('span', { class: 'grow' }), iconButton('trash', 'Cancel recording', () => stopRecording(false)), iconButton('send', 'Send voice message', () => stopRecording(true), 'active'));
  const normalRow = h('div', { class: 'composer' }, iconButton('smile', 'Emoji', () => { emojiPop.hidden = !emojiPop.hidden; }), iconButton('attach', 'Attach files', () => { fileInput.accept = store.state.rules ? Object.keys(store.state.rules.allowedMimeTypes).join(',') : ''; fileInput.click(); }), h('div', { class: 'grow' }, ta), micBtn, sendBtn);
  const composerEl = h('div', { class: 'composer-wrap' }, bannerIn, uploadsEl, h('div', { class: 'row' }, normalRow, recBar), fileInput);
  recBar.parentElement.style.position = 'relative';

  const autosize = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(140, ta.scrollHeight)}px`; };
  const setBanner = () => {
    bannerIn.hidden = !replyTo && !editing;
    bannerIn.replaceChildren(...(editing ? [icon('edit', 16), h('div', { class: 'grow ellipsis' }, `Editing: ${editing.body}`)] : replyTo ? [icon('reply', 16), h('div', { class: 'grow ellipsis' }, `Replying to ${replyTo.senderId === me.id ? 'yourself' : conv()?.members.find((x) => x.userId === replyTo.senderId)?.profile.displayName || 'message'}: ${fmt.messagePreview(replyTo)}`)] : []),
      iconButton('close', 'Cancel', () => composerApi.clear()));
  };
  const composerApi = {
    reply(m) { editing = null; replyTo = m; setBanner(); ta.focus(); },
    edit(m) { replyTo = null; editing = m; ta.value = m.body; autosize(); setBanner(); ta.focus(); },
    clear() { const wasEditing = editing; replyTo = null; editing = null; if (wasEditing) { ta.value = ''; autosize(); } setBanner(); },
  };
  function renderUploads() {
    uploadsEl.hidden = uploads.length === 0;
    uploadsEl.replaceChildren(...uploads.map((u) => h('div', { class: `upload ${u.state === 'error' ? 'err' : ''}` },
      h('div', { class: 'row gap' }, icon(u.state === 'ready' ? 'check' : u.state === 'error' ? 'warn' : 'attach', 16), h('span', { class: 'grow ellipsis' }, u.file.name),
        u.state === 'error' ? iconButton('retry', 'Retry upload', () => { uploads.splice(uploads.indexOf(u), 1); startUpload(u.file, u.kind); }) : null,
        iconButton('close', u.state === 'uploading' ? 'Cancel upload' : 'Remove', () => { u.ctrl.abort(); uploads.splice(uploads.indexOf(u), 1); renderUploads(); })),
      u.state === 'error' ? h('div', { class: 'hint bad' }, u.error) : h('div', { class: 'bar' }, (() => { const s = h('span'); s.style.width = `${Math.round((u.state === 'ready' ? 1 : u.progress) * 100)}%`; return s; })()))));
  }
  async function startUpload(file, kind) {
    const u = { file, kind, state: 'uploading', progress: 0, ctrl: new AbortController(), media: null, error: '' };
    uploads.push(u); renderUploads();
    try {
      u.media = await ctx.uploader.upload({ file, purpose: 'message', conversationId: convId, kind, signal: u.ctrl.signal, onProgress: (p) => { u.progress = p; renderUploads(); } });
      u.state = 'ready';
      if (kind === 'voice') { outbox.send({ conversationId: convId, media: u.media }); uploads.splice(uploads.indexOf(u), 1); }
    } catch (e) {
      if (e.code === 'aborted') return;
      u.state = 'error'; u.error = e.message || 'Upload failed';
    }
    if (!destroyed) renderUploads();
  }
  const addFiles = (files) => { for (const f of files) startUpload(f); };
  fileInput.addEventListener('change', () => { addFiles([...fileInput.files]); fileInput.value = ''; });
  container.addEventListener('dragover', (e) => e.preventDefault());
  container.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer?.files?.length) addFiles([...e.dataTransfer.files]); });
  ta.addEventListener('paste', (e) => { const files = [...(e.clipboardData?.files || [])]; if (files.length) { e.preventDefault(); addFiles(files); } });

  async function doSend() {
    if (editing) {
      const body = ta.value.trim(); const target = editing;
      if (!body || body === target.body) { composerApi.clear(); return; }
      try { store.upsertMessages([(await api.editMessage(target.id, body)).message]); composerApi.clear(); } catch (e) { toast(describeError(e), 'error'); }
      return;
    }
    if (uploads.some((u) => u.state === 'uploading')) { toast('Please wait for uploads to finish', 'info'); return; }
    const text = ta.value.replace(/\s+$/, ''); const ready = uploads.filter((u) => u.state === 'ready');
    if (!text.trim() && !ready.length) return;
    if (ready.length) ready.forEach((u, i) => outbox.send({ conversationId: convId, media: u.media, body: i === 0 ? text : '', replyTo: i === 0 ? replyTo : null }));
    else outbox.send({ conversationId: convId, body: text, replyTo });
    for (const u of ready) uploads.splice(uploads.indexOf(u), 1);
    ta.value = ''; autosize(); drafts.delete(convId); replyTo = null; setBanner(); renderUploads();
    requestAnimationFrame(() => scrollBottom());
  }
  let lastTyping = 0;
  ta.addEventListener('input', () => {
    autosize(); drafts.set(convId, ta.value);
    if (ta.value && !editing && Date.now() - lastTyping > 3000) { lastTyping = Date.now(); api.typing(convId).catch(() => {}); }
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); doSend(); }
    if (e.key === 'Escape') composerApi.clear();
  });

  async function startRecording() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { toast('Voice recording is not supported on this device', 'error'); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { toast('Microphone unavailable or permission denied', 'error'); return; }
    const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    recorder = { rec, stream, chunks: [], startedAt: Date.now(), send: false, timer: null };
    rec.ondataavailable = (e) => { if (e.data.size) recorder.chunks.push(e.data); };
    rec.onstop = () => {
      const r = recorder; recorder = null;
      clearInterval(r.timer); r.stream.getTracks().forEach((t) => t.stop());
      normalRow.hidden = false; recBar.hidden = true;
      const secs = (Date.now() - r.startedAt) / 1000;
      if (!r.send || destroyed) return;
      if (secs < 1) { toast('Recording too short', 'info'); return; }
      const type = (r.rec.mimeType || 'audio/webm').split(';')[0];
      startUpload(new File([new Blob(r.chunks, { type })], `voice-${Date.now()}.${type.includes('ogg') ? 'ogg' : 'webm'}`, { type }), 'voice');
    };
    rec.start(250);
    normalRow.hidden = true; recBar.hidden = false;
    recorder.timer = setInterval(() => { const s = (Date.now() - recorder.startedAt) / 1000; recTime.textContent = fmt.formatDuration(s); if (s >= 300) stopRecording(true); }, 250);
  }
  function stopRecording(send) { if (recorder) { recorder.send = send; if (recorder.rec.state !== 'inactive') recorder.rec.stop(); } }

  // ----- wiring
  const chat = h('div', { class: 'chat' }, head, searchBar, searchResults, h('div', { class: 'chat-body' }, list, jumpBtn), composerEl, emojiPop);
  container.replaceChildren(chat);
  ta.value = drafts.get(convId) || ''; autosize(); renderHeader(); setBanner(); renderUploads();
  offs.push(store.on('messages', (d) => { if (d.conversationId === convId) { render(); maybeMarkRead(); } }));
  offs.push(store.on('conversations', () => { if (!conv()) { container.replaceChildren(emptyState('Conversation unavailable', 'You are no longer a member of this conversation.', 'users')); destroy(); return; } renderHeader(); render(); }));
  offs.push(store.on('typing', renderHeader));
  offs.push(store.on('presence', renderHeader));
  const onFocus = () => maybeMarkRead();
  window.addEventListener('focus', onFocus); offs.push(() => window.removeEventListener('focus', onFocus));
  if (store.state.loaded.has(convId)) { render({ forceBottom: true }); maybeMarkRead(); } else loadInitial();
  setTimeout(() => ta.focus(), 0);

  function destroy() {
    if (destroyed) return;
    destroyed = true; offs.forEach((f) => f()); runSearch.cancel();
    stopRecording(false);
    uploads.forEach((u) => u.ctrl.abort());
  }
  return { destroy, jumpTo, reload: loadInitial };
}
