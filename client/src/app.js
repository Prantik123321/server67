// Application bootstrap: configuration, session restore, sync engine and screen routing.
import { createHttp, createApi, describeError } from './services/api.js';
import { createSessionStore } from './services/session.js';
import { createStore } from './services/store.js';
import { createSyncEngine } from './services/sync.js';
import { createUploader } from './services/uploader.js';
import { createNotifier } from './services/notify.js';
import { h, button, toast } from './components/ui.js';
import { renderAuth } from './pages/auth.js';
import { mountShell } from './pages/shell.js';
import { createOutbox } from './pages/chat.js';

const root = document.getElementById('app');
const splash = document.getElementById('splash');
const hideSplash = () => { splash.classList.add('hide'); setTimeout(() => splash.remove(), 400); };

function fatal(title, message, retry) {
  root.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'auth-card' },
    h('div', { class: 'auth-brand' }, h('img', { src: '/assets/icons/logo.svg', alt: '' }), h('h1', {}, 'NodeShare')),
    h('div', { class: 'notice error', role: 'alert' }, h('strong', {}, title), h('div', {}, message)),
    retry ? button('Try again', { variant: 'primary', icon: 'retry', onClick: retry }) : null)));
  hideSplash();
}

async function main() {
  const bridge = window.nodeshare;
  if (!bridge) return fatal('Unsupported environment', 'NodeShare must be started through the desktop application.');
  const cfg = await bridge.getConfig();
  if (!cfg.apiBaseUrl) return fatal('Server not configured', cfg.error || 'Missing server URL.');

  const session = createSessionStore(bridge.session);
  const store = createStore();
  let sync;
  const signOut = async ({ remote = true } = {}) => {
    sync?.stop();
    if (remote) { try { await api.logout(); } catch { /* token may already be invalid; local sign-out still proceeds */ } }
    await session.clear();
    location.reload();
  };
  const http = createHttp({ baseUrl: cfg.apiBaseUrl, session, onSessionExpired: () => { toast('Your session expired. Please sign in again.', 'error'); signOut({ remote: false }); } });
  const api = createApi(http);
  const rules = () => (store.state.rules ? Promise.resolve(store.state.rules) : api.mediaRules().then((r) => (store.state.rules = r)));
  const notifier = createNotifier({ store, bridge });

  const ctx = { api, store, session, bridge, cfg, notifier, signOut, uploader: createUploader({ api, getRules: rules }) };
  ctx.refreshFriends = async () => { store.state.friends = await api.friends(); store.emit('friends'); };
  const refreshAll = async () => {
    const [c] = await Promise.all([api.conversations(), ctx.refreshFriends()]);
    store.upsertConversations(c.conversations);
    store.removeConversationsNotIn(c.conversations.map((x) => x.id));
  };

  sync = createSyncEngine({
    api, store,
    onFresh: (msgs) => { if (msgs.length) notifier.incoming(msgs); },
    fullRefresh: async () => { store.state.loaded.clear(); await refreshAll(); },
    onReconnect: async () => { ctx.outbox.retryAll(); },
    onAuthLost: () => {},
    isVisible: () => !document.hidden && document.hasFocus(),
    isOnline: () => navigator.onLine,
  });
  ctx.sync = sync;
  ctx.outbox = createOutbox(ctx);

  async function start() {
    store.state.me = (await api.me()).user;
    const first = await api.sync();
    store.state.cursor = first.cursor;
    store.state.friendsVersion = first.friendsVersion;
    await refreshAll();
    mountShell(root, ctx);
    sync.start();
    hideSplash();
  }
  const guardedStart = async () => {
    try { await start(); } catch (e) {
      if (e.status === 401) { await session.clear(); renderAuth(root, ctx, guardedStart); hideSplash(); return; }
      fatal(e.isNetwork ? 'You appear to be offline' : 'Could not load NodeShare', describeError(e), () => { splash.classList.remove('hide'); guardedStart(); });
    }
  };

  store.on('conversations', () => { const n = store.totalUnread(); document.title = n ? `(${n}) NodeShare` : 'NodeShare'; });
  bridge.onNotificationClick((id) => store.emit('open', id));
  window.addEventListener('online', () => sync.poke());
  window.addEventListener('focus', () => sync.poke());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync.poke(); });

  const saved = await session.load();
  if (saved) await guardedStart();
  else { renderAuth(root, ctx, guardedStart); hideSplash(); }
}

main().catch((e) => { console.error(e); fatal('NodeShare failed to start', e.message || 'Unknown error'); });
