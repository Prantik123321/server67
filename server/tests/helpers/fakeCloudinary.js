'use strict';
// MOCK of the Cloudinary Admin API (fetch-level) used only by tests. The real
// services/cloudinary.js code runs unchanged on top of it (URL building, auth header, response mapping).

function createFakeCloudinaryFetch() {
  const assets = new Map();
  const state = { mode: 'ok', deleted: [], calls: 0 };
  const fetchImpl = async (url, opts = {}) => {
    state.calls += 1;
    if (state.mode === 'down') throw new TypeError('fetch failed');
    if (state.mode === 'error') return new Response('{"error":"boom"}', { status: 500 });
    if (!/^Basic /.test(opts.headers?.Authorization || '')) return new Response('{}', { status: 401 });
    const u = new URL(url);
    const m = u.pathname.match(/^\/v1_1\/([^/]+)\/resources\/(image|video|raw)\/(authenticated|upload)(?:\/(.+))?$/);
    if (!m) return new Response('{}', { status: 404 });
    if (opts.method === 'GET') {
      const a = assets.get(`${m[2]}/${m[3]}/${decodeURIComponent(m[4])}`);
      return a ? Response.json(a) : new Response('{}', { status: 404 });
    }
    if (opts.method === 'DELETE') {
      for (const id of u.searchParams.getAll('public_ids[]')) {
        assets.delete(`${m[2]}/${m[3]}/${id}`);
        state.deleted.push(id);
      }
      return Response.json({ deleted: {} });
    }
    return new Response('{}', { status: 405 });
  };
  return {
    fetchImpl,
    state,
    /** Simulates the browser having uploaded the file using the signed authorization. */
    simulateUpload(authorization, asset) {
      const { public_id: id, type } = authorization.upload.fields;
      assets.set(`${authorization.upload.resourceType}/${type}/${id}`, { version: 1700000000, format: 'jpg', ...asset });
    },
  };
}

module.exports = { createFakeCloudinaryFetch };
