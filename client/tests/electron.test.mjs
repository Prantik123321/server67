// CLIENT tests for the Electron layer that can run without Electron: config resolution, CSP, IPC validation,
// encrypted session storage (with a fake safeStorage) and static checks of the security-critical window options.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizeApiBase, resolveConfig } = require('../lib/config');
const sec = require('../lib/security');
const { createSecureStore } = require('../lib/secureStore');
const root = path.join(import.meta.dirname, '..');

test('config: only https (or http on loopback) without credentials is accepted; trailing slashes are removed', () => {
  assert.equal(normalizeApiBase('https://api.example.com/'), 'https://api.example.com');
  assert.equal(normalizeApiBase('https://api.example.com/base/'), 'https://api.example.com/base');
  assert.equal(normalizeApiBase('http://localhost:3000'), 'http://localhost:3000');
  for (const bad of ['http://api.example.com', 'ftp://x.com', 'javascript:alert(1)', 'https://u:p@x.com', 'https://x.com?a=1', '', null, 42, 'not a url']) assert.equal(normalizeApiBase(bad), null, String(bad));
});

test('config: resolution order env > exe-adjacent file > userData file > build-time; clear error when nothing is valid', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-'));
  const exe = path.join(dir, 'exe'); const ud = path.join(dir, 'ud'); const app = path.join(dir, 'app');
  for (const d of [exe, ud, app]) fs.mkdirSync(d);
  const args = (env = {}) => ({ env, exeDir: exe, userDataDir: ud, appDir: app });
  assert.match(resolveConfig(args()).error, /No valid server URL/);
  fs.writeFileSync(path.join(app, 'build-config.json'), JSON.stringify({ apiBaseUrl: 'https://built.example.com' }));
  assert.deepEqual([resolveConfig(args()).apiBaseUrl, resolveConfig(args()).source], ['https://built.example.com', 'build-time config']);
  fs.writeFileSync(path.join(ud, 'config.json'), JSON.stringify({ apiBaseUrl: 'https://user.example.com' }));
  assert.equal(resolveConfig(args()).apiBaseUrl, 'https://user.example.com');
  fs.writeFileSync(path.join(exe, 'nodeshare.config.json'), JSON.stringify({ apiBaseUrl: 'https://exe.example.com' }));
  assert.equal(resolveConfig(args()).apiBaseUrl, 'https://exe.example.com');
  assert.equal(resolveConfig(args({ NODESHARE_API_BASE_URL: 'https://env.example.com' })).apiBaseUrl, 'https://env.example.com');
  fs.writeFileSync(path.join(exe, 'nodeshare.config.json'), JSON.stringify({ apiBaseUrl: 'http://insecure.example.com' }));
  assert.equal(resolveConfig(args()).apiBaseUrl, 'https://user.example.com', 'an insecure override is ignored, not trusted');
});

test('CSP: no inline script/style, no remote scripts, connect-src limited to API + Cloudinary', () => {
  const csp = sec.buildCsp('https://api.example.com');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.ok(!/unsafe-inline|unsafe-eval/.test(csp));
  assert.match(csp, /connect-src 'self' https:\/\/api\.example\.com https:\/\/api\.cloudinary\.com/);
  assert.match(csp, /object-src blob:/);
});

test('IPC validation: sender origin, external URLs, notification payload and session payload', () => {
  assert.equal(sec.isTrustedSender({ senderFrame: { url: 'app://nodeshare/index.html' } }), true);
  assert.equal(sec.isTrustedSender({ senderFrame: { url: 'https://evil.com/' } }), false);
  assert.equal(sec.isTrustedSender({ senderFrame: { url: 'app://nodeshare.evil.com/' } }), false);
  assert.equal(sec.isTrustedSender({}), false);
  assert.equal(sec.isSafeExternalUrl('https://example.com/a'), true);
  for (const bad of ['http://example.com', 'file:///c:/windows/system32/calc.exe', 'javascript:1', 'smb://x', 'https://a:b@example.com', 'x']) assert.equal(sec.isSafeExternalUrl(bad), false, bad);
  assert.equal(sec.validateNotification({ title: '' }), null);
  assert.equal(sec.validateNotification('x'), null);
  assert.deepEqual(sec.validateNotification({ title: 'T', body: 'B', conversationId: 'nope' }), { title: 'T', body: 'B', conversationId: null });
  assert.equal(sec.validateSession({ accessToken: 'a', refreshToken: 'r', expiresAt: 1, user: { id: 'u', email: 'e', password: 'leak' } }).user.password, undefined);
  assert.equal(sec.validateSession({ accessToken: 'a' }), null);
});

test('secure store: session is encrypted at rest; nothing is written when encryption is unavailable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-'));
  let available = true;
  const safeStorage = { isEncryptionAvailable: () => available, encryptString: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)), decryptString: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString() };
  const store = createSecureStore({ safeStorage, dir });
  assert.equal(store.save({ accessToken: 'SECRET-TOKEN' }), true);
  assert.ok(!fs.readFileSync(path.join(dir, 'session.bin')).toString().includes('SECRET-TOKEN'), 'token is not stored in plaintext');
  assert.deepEqual(store.load(), { accessToken: 'SECRET-TOKEN' });
  store.clear();
  assert.equal(store.load(), null);
  available = false;
  assert.equal(store.save({ accessToken: 'x' }), false);
  assert.ok(!fs.existsSync(path.join(dir, 'session.bin')));
});

test('Electron hardening is present in main.js and the preload exposes no raw ipcRenderer or Node API', () => {
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  for (const needle of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true', 'webSecurity: true', 'setWindowOpenHandler', 'will-navigate', 'isTrustedSender', 'setPermissionRequestHandler', 'safeStorage']) assert.ok(main.includes(needle), `main.js must contain ${needle}`);
  assert.ok(!/nodeIntegration:\s*true|contextIsolation:\s*false|webSecurity:\s*false|sandbox:\s*false/.test(main));
  const pre = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
  assert.ok(!/exposeInMainWorld\([^)]*ipcRenderer\s*[,}]/.test(pre.replace(/\s+/g, ' ')) && !pre.includes("require('fs')") && !pre.includes('child_process'));
});

test('renderer source contains no dynamic code execution, inline handlers or secret keys', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const files = walk(path.join(root, 'src')).filter((f) => /\.(js|html)$/.test(f));
  assert.ok(files.length > 5);
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    assert.ok(!/\beval\(|new Function\(|document\.write\(/.test(t), `${f}: dynamic code`);
    assert.ok(!/\son(click|load|error)=/i.test(t), `${f}: inline handler`);
    assert.ok(!/CLOUDINARY_API_SECRET|SUPABASE_SECRET|service_role|MONGODB_URI/i.test(t), `${f}: secret reference`);
    if (f.endsWith('.html')) assert.ok(!/<script(?![^>]*\ssrc=)/i.test(t) && !/<style/i.test(t) && !/\sstyle=/i.test(t), `${f}: inline script/style`);
  }
});
