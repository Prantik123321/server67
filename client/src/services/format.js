// Pure formatting helpers (unit-tested).

export const pad = (n) => String(n).padStart(2, '0');
export const formatTime = (iso) => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

export function dayLabel(iso, now = new Date()) {
  const d = new Date(iso);
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(1)} GB`;
}

export function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

export const initials = (name) => (name || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() || '').join('') || '?';

export function hueOf(id) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

export function presenceLabel(p, now = Date.now()) {
  if (!p) return '';
  if (p.online) return 'online';
  if (p.lastSeenAt) {
    const mins = Math.round((now - new Date(p.lastSeenAt).getTime()) / 60000);
    if (mins < 1) return 'last seen just now';
    if (mins < 60) return `last seen ${mins} min ago`;
    return `last seen ${dayLabel(p.lastSeenAt, new Date(now)).toLowerCase()} at ${formatTime(p.lastSeenAt)}`;
  }
  return '';
}

export function messagePreview(m, nameOf = () => '') {
  if (!m) return 'No messages yet';
  if (m.deletedAt) return 'Message deleted';
  const labels = { image: 'Photo', video: 'Video', audio: 'Audio', voice: 'Voice message', document: m.media ? `File: ${m.media.name}` : 'File' };
  if (m.type === 'system') return m.body;
  const who = nameOf(m.senderId);
  const text = labels[m.type] ? `${labels[m.type]}${m.body ? `: ${m.body}` : ''}` : m.body;
  return who ? `${who}: ${text}` : text;
}

export function conversationTitle(conv, meId) {
  if (conv.type === 'group') return conv.title || 'Group';
  const other = conv.members.find((m) => m.userId !== meId);
  return other ? other.profile.displayName : 'Conversation';
}

export const isImageMime = (m) => /^image\//.test(m);
export const isTextPreviewable = (m) => ['text/plain', 'text/csv', 'text/markdown'].includes(m);
