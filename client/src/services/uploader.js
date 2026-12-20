// Secure upload pipeline: server-issued signed authorization -> direct upload to storage (with progress,
// retries for interrupted connections, abort) -> server-side verification -> media id for the message.

export class UploadError extends Error {
  constructor(code, message, retryable = false) {
    super(message);
    this.name = 'UploadError';
    this.code = code;
    this.retryable = retryable;
  }
}

export const xhrTransport = {
  send({ url, fields, file, fileField = 'file', onProgress, signal }) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.append(k, v);
      fd.append(fileField, file); // the file part must come last
      xhr.open('POST', url);
      xhr.timeout = 10 * 60 * 1000;
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) return resolve();
        let msg = `Upload rejected (${xhr.status})`;
        try { msg = JSON.parse(xhr.responseText).error.message || msg; } catch { /* keep default */ }
        reject(new UploadError('upload_rejected', msg, xhr.status >= 500 || xhr.status === 429));
      };
      xhr.onerror = () => reject(new UploadError('network_error', 'The connection was interrupted during upload', true));
      xhr.ontimeout = () => reject(new UploadError('timeout', 'The upload timed out', true));
      xhr.onabort = () => reject(new UploadError('aborted', 'Upload cancelled'));
      signal?.addEventListener('abort', () => xhr.abort(), { once: true });
      xhr.send(fd);
    });
  },
};

export function createUploader({ api, transport = xhrTransport, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), getRules }) {
  const rulesFn = getRules || (() => api.mediaRules());

  async function validate(file, purpose, kind) {
    const rules = await rulesFn();
    const mime = (file.type || '').split(';')[0].toLowerCase();
    const family = rules.allowedMimeTypes[mime];
    if (!family) throw new UploadError('unsupported_media_type', `"${file.name}" has an unsupported file type${mime ? ` (${mime})` : ''}`);
    if (purpose !== 'message' && family !== 'image') throw new UploadError('unsupported_media_type', 'Pictures must be image files');
    const effective = purpose === 'message' ? (kind === 'voice' ? 'voice' : family) : 'avatar';
    const max = rules.maxBytes[effective];
    if (file.size > max) throw new UploadError('file_too_large', `"${file.name}" is too large (maximum ${Math.floor(max / 1048576)} MB)`);
    if (file.size === 0) throw new UploadError('empty_file', `"${file.name}" is empty`);
  }

  async function upload({ file, purpose = 'message', conversationId, kind, onProgress, signal }) {
    await validate(file, purpose, kind);
    const auth = await api.authorizeUpload({
      purpose, conversationId, kind, mimeType: file.type, fileName: file.name || 'voice-message', bytes: file.size,
    });
    const discard = () => api.deleteMedia(auth.media.id).catch(() => {});
    for (let attempt = 1; ; attempt++) {
      try {
        await transport.send({ url: auth.upload.url, fields: auth.upload.fields, file, fileField: auth.upload.fileField, onProgress, signal });
        break;
      } catch (e) {
        if (signal?.aborted || e.code === 'aborted') { await discard(); throw new UploadError('aborted', 'Upload cancelled'); }
        if (!e.retryable || attempt >= 3) { await discard(); throw e; }
        await sleep(1000 * attempt);
      }
    }
    for (let attempt = 1; ; attempt++) {
      try {
        return (await api.completeUpload(auth.media.id)).media;
      } catch (e) {
        const transient = e.isNetwork || e.code === 'upload_not_found' || e.status === 502;
        if (!transient || attempt >= 4) throw e;
        await sleep(800 * attempt);
      }
    }
  }
  return { upload, validate };
}
