'use strict';
// Generates NodeShare brand assets without any dependencies: logo SVG, PNGs, Windows ICO and notification sounds.
// Output is committed; re-run with `npm run assets` only when changing the brand.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ICONS = path.join(__dirname, '..', 'assets', 'icons');
const SOUNDS = path.join(__dirname, '..', 'assets', 'sounds');
fs.mkdirSync(ICONS, { recursive: true });
fs.mkdirSync(SOUNDS, { recursive: true });

// ---------- logo geometry (100x100 design space): a "share" graph of three connected nodes ----------
const NODES = [{ x: 30, y: 50, r: 11 }, { x: 70, y: 27, r: 9 }, { x: 70, y: 73, r: 9 }];
const LINKS = [[0, 1], [0, 2]];
const LINE_W = 5;
const C1 = [124, 92, 255];
const C2 = [34, 211, 238];

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="512" height="512" role="img" aria-label="NodeShare">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c5cff"/><stop offset="1" stop-color="#22d3ee"/></linearGradient></defs>
  <rect width="100" height="100" rx="22" fill="url(#g)"/>
  <g stroke="#fff" stroke-width="${LINE_W}" stroke-linecap="round" fill="none">${LINKS.map(([a, b]) => `<line x1="${NODES[a].x}" y1="${NODES[a].y}" x2="${NODES[b].x}" y2="${NODES[b].y}"/>`).join('')}</g>
  <g fill="#fff">${NODES.map((n) => `<circle cx="${n.x}" cy="${n.y}" r="${n.r}"/>`).join('')}</g>
</svg>
`;
fs.writeFileSync(path.join(ICONS, 'logo.svg'), svg);

const sdfRoundRect = (px, py) => {
  const r = 22;
  const qx = Math.abs(px - 50) - (50 - r);
  const qy = Math.abs(py - 50) - (50 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const sdfSegment = (px, py, a, b) => {
  const dx = b.x - a.x; const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
};
const glyphDist = (px, py) => {
  let d = Infinity;
  for (const n of NODES) d = Math.min(d, Math.hypot(px - n.x, py - n.y) - n.r);
  for (const [a, b] of LINKS) d = Math.min(d, sdfSegment(px, py, NODES[a], NODES[b]) - LINE_W / 2);
  return d;
};

function renderRGBA(size) {
  const ss = size <= 64 ? 4 : 3;
  const px = Buffer.alloc(size * size * 4);
  const scale = 100 / size;
  const edge = scale / ss; // anti-aliasing width in design units
  const cov = (d) => Math.max(0, Math.min(1, 0.5 - d / edge));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let a = 0; let r = 0; let g = 0; let b = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const ux = (x + (sx + 0.5) / ss) * scale;
          const uy = (y + (sy + 0.5) / ss) * scale;
          const bg = cov(sdfRoundRect(ux, uy));
          if (bg <= 0) continue;
          const t = Math.max(0, Math.min(1, (ux + uy) / 200));
          const gl = cov(glyphDist(ux, uy));
          const cr = C1[0] + (C2[0] - C1[0]) * t; const cg = C1[1] + (C2[1] - C1[1]) * t; const cb = C1[2] + (C2[2] - C1[2]) * t;
          r += (cr * (1 - gl) + 255 * gl) * bg; g += (cg * (1 - gl) + 255 * gl) * bg; b += (cb * (1 - gl) + 255 * gl) * bg; a += bg;
        }
      }
      const i = (y * size + x) * 4;
      const n = ss * ss;
      if (a > 0) { px[i] = Math.round(r / a); px[i + 1] = Math.round(g / a); px[i + 2] = Math.round(b / a); px[i + 3] = Math.round((a / n) * 255); }
    }
  }
  return px;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const pngs = {};
for (const s of [16, 32, 48, 64, 128, 256, 512]) pngs[s] = encodePng(s, renderRGBA(s));
fs.writeFileSync(path.join(ICONS, 'icon.png'), pngs[512]);
fs.writeFileSync(path.join(ICONS, 'icon-256.png'), pngs[256]);
fs.writeFileSync(path.join(ICONS, 'icon-64.png'), pngs[64]);
fs.writeFileSync(path.join(ICONS, 'icon-32.png'), pngs[32]);

// ICO container with PNG-compressed images (supported by Windows Vista+ and electron-builder).
const sizes = [16, 32, 48, 64, 128, 256];
const header = Buffer.alloc(6); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = 6 + sizes.length * 16;
const dir = []; const images = [];
for (const s of sizes) {
  const e = Buffer.alloc(16);
  e[0] = s === 256 ? 0 : s; e[1] = s === 256 ? 0 : s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(pngs[s].length, 8); e.writeUInt32LE(offset, 12);
  offset += pngs[s].length; dir.push(e); images.push(pngs[s]);
}
fs.writeFileSync(path.join(ICONS, 'icon.ico'), Buffer.concat([header, ...dir, ...images]));

// ---------- original notification sounds (16-bit mono WAV, additive sine synthesis) ----------
const RATE = 44100;
function tone(buf, startSec, freq, durSec, gain, attack = 0.008) {
  const start = Math.floor(startSec * RATE);
  const n = Math.floor(durSec * RATE);
  for (let i = 0; i < n && start + i < buf.length; i++) {
    const t = i / RATE;
    const env = Math.min(1, t / attack) * Math.exp(-t * (5 / durSec));
    buf[start + i] += gain * env * (Math.sin(2 * Math.PI * freq * t) + 0.25 * Math.sin(4 * Math.PI * freq * t) + 0.08 * Math.sin(6 * Math.PI * freq * t));
  }
}
function wav(name, seconds, notes) {
  const f = new Float32Array(Math.floor(seconds * RATE));
  for (const n of notes) tone(f, ...n);
  const data = Buffer.alloc(f.length * 2);
  for (let i = 0; i < f.length; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, f[i] * 0.6)) * 32767), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(path.join(SOUNDS, name), Buffer.concat([h, data]));
}
wav('message.wav', 0.55, [[0, 784, 0.22, 0.5], [0.11, 1175, 0.4, 0.45]]);            // G5 -> D6 : incoming message
wav('notification.wav', 0.9, [[0, 523, 0.3, 0.4], [0.13, 659, 0.3, 0.4], [0.26, 784, 0.55, 0.45]]); // C-E-G : group / generic
wav('sent.wav', 0.16, [[0, 988, 0.14, 0.3, 0.003]]);                                   // soft tick : message sent
console.log('Assets written to assets/icons and assets/sounds');
