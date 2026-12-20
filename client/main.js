'use strict';

const { app, BrowserWindow, ipcMain, protocol, session, safeStorage, Notification, shell, net, Menu } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const { resolveConfig } = require('./lib/config');
const { createSecureStore } = require('./lib/secureStore');
const { APP_ORIGIN, buildCsp, isTrustedSender, isSafeExternalUrl, validateNotification, validateSession } = require('./lib/security');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

if (!app.requestSingleInstanceLock()) app.quit();

const SRC = path.join(__dirname, 'src');
const ASSETS = path.join(__dirname, 'assets');
let win = null;
let config = null;
let store = null;

function mimeFor(file) {
  const ext = path.extname(file).toLowerCase();
  return { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.wav': 'audio/wav', '.json': 'application/json' }[ext] || 'application/octet-stream';
}

/** Serves src/ and assets/ over app://nodeshare with the CSP attached. Path traversal is rejected. */
function registerAppProtocol() {
  const apiOrigin = config.apiBaseUrl ? new URL(config.apiBaseUrl).origin : '';
  const csp = buildCsp(apiOrigin);
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const base = rel.startsWith('/assets/') ? ASSETS : SRC;
    const file = path.normalize(path.join(base, rel.startsWith('/assets/') ? rel.slice('/assets'.length) : rel));
    if (!file.startsWith(base + path.sep)) return new Response('Forbidden', { status: 403 });
    try {
      const res = await net.fetch(pathToFileURL(file).toString());
      const headers = new Headers(res.headers);
      headers.set('Content-Type', mimeFor(file));
      headers.set('Content-Security-Policy', csp);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(res.body, { status: res.status, headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 860, minHeight: 560, show: false, backgroundColor: '#0e1016', title: 'NodeShare',
    icon: path.join(ASSETS, 'icons', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      allowRunningInsecureContent: false, spellcheck: false, devTools: !app.isPackaged,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`${APP_ORIGIN}/`)) {
      e.preventDefault();
      if (isSafeExternalUrl(url)) shell.openExternal(url);
    }
  });
  win.on('closed', () => { win = null; });
  win.loadURL(`${APP_ORIGIN}/index.html`);
}

function registerIpc() {
  const guard = (fn) => (event, ...args) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted IPC sender');
    return fn(...args);
  };
  ipcMain.handle('config:get', guard(() => ({ apiBaseUrl: config.apiBaseUrl, source: config.source, error: config.error, version: app.getVersion(), canPersistSession: store.canPersist() })));
  ipcMain.handle('session:load', guard(() => store.load()));
  ipcMain.handle('session:save', guard((s) => {
    const clean = validateSession(s);
    if (!clean) throw new Error('Invalid session payload');
    return store.save(clean);
  }));
  ipcMain.handle('session:clear', guard(() => { store.clear(); return true; }));
  ipcMain.handle('app:openExternal', guard(async (url) => {
    if (!isSafeExternalUrl(url)) return false;
    await shell.openExternal(url);
    return true;
  }));
  ipcMain.handle('notify:show', guard((payload) => {
    const p = validateNotification(payload);
    if (!p || !Notification.isSupported()) return false;
    const n = new Notification({ title: p.title, body: p.body, silent: true, icon: path.join(ASSETS, 'icons', 'icon-256.png') });
    n.on('click', () => {
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      if (p.conversationId) win.webContents.send('notify:click', p.conversationId);
    });
    n.show();
    return true;
  }));
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault());
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
  config = resolveConfig({ env: process.env, exeDir: portableDir, userDataDir: app.getPath('userData'), appDir: __dirname });
  store = createSecureStore({ safeStorage, dir: app.getPath('userData') });
  // Only the microphone (voice messages) and notifications are ever granted, and only to our own origin.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    const own = (details.requestingUrl || '').startsWith(`${APP_ORIGIN}/`);
    const audioOnly = permission === 'media' && Array.isArray(details.mediaTypes) && details.mediaTypes.every((t) => t === 'audio');
    cb(own && (audioOnly || permission === 'notifications'));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => origin === APP_ORIGIN && ['media', 'notifications'].includes(permission));
  registerAppProtocol();
  registerIpc();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
