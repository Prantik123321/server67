// Shared UI building blocks. Content is always inserted as text nodes (never innerHTML) except for the static SVG icon set below.
import { hueOf, initials } from '../services/format.js';

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (['value', 'checked', 'disabled', 'hidden', 'selected', 'multiple'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (c) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  children.forEach(add);
  return el;
}

const ICONS = {
  send: 'M22 2 11 13 M22 2 15 22l-4-9-9-4 20-7z',
  attach: 'M21.4 11.1 12.2 20.3a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5',
  mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z M19 10v2a7 7 0 0 1-14 0v-2 M12 19v3 M8 22h8',
  stop: 'M6 6h12v12H6z',
  smile: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M8 14s1.5 2 4 2 4-2 4-2 M9 9h.01 M15 9h.01',
  reply: 'M9 14 4 9l5-5 M4 9h10a6 6 0 0 1 6 6v3',
  forward: 'M15 14l5-5-5-5 M20 9H10a6 6 0 0 0-6 6v3',
  edit: 'M12 20h9 M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  trash: 'M3 6h18 M8 6V4h8v2 M19 6l-1 14H6L5 6 M10 11v6 M14 11v6',
  more: 'M12 5h.01 M12 12h.01 M12 19h.01',
  close: 'M18 6 6 18 M6 6l12 12',
  check: 'M20 6 9 17l-5-5',
  check2: 'M1 13l4 4L15 7 M9 16l1 1L22 6',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.3-4.3',
  users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M23 21v-2a4 4 0 0 0-3-3.9 M16 3.1a4 4 0 0 1 0 7.8',
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  settings: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6',
  plus: 'M12 5v14 M5 12h14',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9 M13.7 21a2 2 0 0 1-3.4 0',
  bellOff: 'M18 8a6 6 0 0 0-9.3-5 M6 8c0 7-3 9-3 9h14 M13.7 21a2 2 0 0 1-3.4 0 M1 1l22 22',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9',
  block: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M4.9 4.9l14.2 14.2',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5 M12 15V3',
  play: 'M6 4l14 8-14 8z',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6',
  chat: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  back: 'M19 12H5 M12 19l-7-7 7-7',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 16v-4 M12 8h.01',
  down: 'M6 9l6 6 6-6',
  copy: 'M9 9h11v11H9z M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  retry: 'M23 4v6h-6 M1 20v-6h6 M3.5 9a9 9 0 0 1 14.9-3.4L23 10 M1 14l4.6 4.4A9 9 0 0 0 20.5 15',
  warn: 'M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z M12 9v4 M12 17h.01',
};

export function icon(name, size = 20) {
  const span = document.createElement('span');
  span.className = 'icon';
  const filled = name === 'play' || name === 'stop';
  // Static, trusted SVG markup from the constant table above; no user content is ever interpolated.
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="${name === 'more' ? 3 : 2}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name] || ICONS.info}"/></svg>`;
  return span;
}

export function button(label, { variant = 'secondary', icon: ic, onClick, disabled, title, type = 'button' } = {}) {
  return h('button', { class: `btn btn-${variant}`, type, onClick, disabled, title }, ic ? icon(ic, 16) : null, label ? h('span', {}, label) : null);
}
export const iconButton = (name, title, onClick, extra = '') => h('button', { class: `icon-btn ${extra}`, type: 'button', title, 'aria-label': title, onClick }, icon(name, 20));

export function avatar({ id, name, url, size = 40, online = null }) {
  const wrap = h('div', { class: 'avatar' });
  wrap.style.width = `${size}px`;
  wrap.style.height = `${size}px`;
  wrap.style.fontSize = `${Math.round(size * 0.38)}px`;
  if (url) {
    const img = h('img', { src: url, alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => { img.remove(); wrap.textContent = initials(name); wrap.style.background = `hsl(${hueOf(id || name)} 55% 42%)`; }, { once: true });
    wrap.append(img);
  } else {
    wrap.textContent = initials(name);
    wrap.style.background = `hsl(${hueOf(id || name)} 55% 42%)`;
  }
  if (online === true) wrap.append(h('span', { class: 'presence-dot', title: 'Online' }));
  return wrap;
}

export const spinner = (text) => h('div', { class: 'state' }, h('div', { class: 'spinner' }), text ? h('p', {}, text) : null);
export const emptyState = (title, text, ic = 'chat') => h('div', { class: 'state' }, h('div', { class: 'state-icon' }, icon(ic, 28)), h('h3', {}, title), text ? h('p', {}, text) : null);
export function errorState(message, onRetry) {
  return h('div', { class: 'state error' }, h('div', { class: 'state-icon' }, icon('warn', 28)), h('h3', {}, 'Something went wrong'), h('p', {}, message), onRetry ? button('Try again', { variant: 'primary', icon: 'retry', onClick: onRetry }) : null);
}

let toastHost;
export function toast(message, type = 'info', ms = 4000) {
  if (!toastHost) { toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(toastHost); }
  const t = h('div', { class: `toast toast-${type}` }, message);
  toastHost.append(t);
  setTimeout(() => t.remove(), ms);
}

const modalStack = [];
export function openModal({ title, width = 460, className = '' }) {
  const body = h('div', { class: 'modal-body' });
  const closeBtn = iconButton('close', 'Close', () => close());
  const box = h('div', { class: `modal ${className}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title || 'Dialog' }, title ? h('div', { class: 'modal-head' }, h('h2', {}, title), closeBtn) : null, body);
  box.style.maxWidth = `${width}px`;
  const backdrop = h('div', { class: 'backdrop', onMousedown: (e) => { if (e.target === backdrop) close(); } }, box);
  const onKey = (e) => { if (e.key === 'Escape' && modalStack.at(-1) === api) close(); };
  let closed = false;
  const onCloseCbs = [];
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
    modalStack.splice(modalStack.indexOf(api), 1);
    onCloseCbs.forEach((f) => f());
  }
  const api = { el: box, body, close, onClose: (f) => onCloseCbs.push(f) };
  modalStack.push(api);
  document.addEventListener('keydown', onKey);
  document.body.append(backdrop);
  return api;
}

export function confirmDialog(message, { confirmLabel = 'Confirm', danger = false, title = 'Are you sure?' } = {}) {
  return new Promise((resolve) => {
    const m = openModal({ title, width: 400 });
    let answered = false;
    const answer = (v) => { answered = true; m.close(); resolve(v); };
    m.onClose(() => { if (!answered) resolve(false); });
    m.body.append(h('p', { class: 'muted' }, message), h('div', { class: 'row end gap' }, button('Cancel', { onClick: () => answer(false) }), button(confirmLabel, { variant: danger ? 'danger' : 'primary', onClick: () => answer(true) })));
  });
}

export function popMenu(anchor, items) {
  document.querySelector('.menu')?.remove();
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.clientX, right: anchor.clientX, top: anchor.clientY, bottom: anchor.clientY };
  const menu = h('div', { class: 'menu', role: 'menu' }, items.filter(Boolean).map((it) => h('button', { class: `menu-item ${it.danger ? 'danger' : ''}`, role: 'menuitem', type: 'button', onClick: () => { menu.remove(); it.onClick(); } }, it.icon ? icon(it.icon, 16) : null, it.label)));
  document.body.append(menu);
  const mw = menu.offsetWidth; const mh = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - mw - 8, r.right - mw))}px`;
  menu.style.top = `${r.bottom + mh + 8 > window.innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4}px`;
  const off = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('mousedown', off, true); } };
  setTimeout(() => document.addEventListener('mousedown', off, true), 0);
  return menu;
}

export function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.cancel = () => clearTimeout(t);
  return d;
}

export const EMOJIS = ['😀', '😂', '😊', '😍', '😘', '😎', '🤔', '😢', '😭', '😡', '👍', '👎', '👏', '🙏', '💪', '🔥', '🎉', '❤️', '💔', '✨', '👀', '🙌', '😅', '🤝', '😴', '🤯', '🥳', '😇', '🙈', '💯', '✅', '❌'];
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

/** Opens https links in the system browser through the validated preload bridge. */
export function linkify(text, openExternal) {
  const frag = document.createDocumentFragment();
  const re = /https:\/\/[^\s<>"']+/g;
  let last = 0; let m;
  while ((m = re.exec(text))) {
    if (m.index > last) frag.append(text.slice(last, m.index));
    const url = m[0].replace(/[.,;:!?)]+$/, '');
    frag.append(h('a', { href: url, class: 'link', onClick: (e) => { e.preventDefault(); openExternal?.(url); } }, url));
    last = m.index + url.length;
    re.lastIndex = last;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}
