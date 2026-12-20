'use strict';

const crypto = require('crypto');
const { AppError } = require('../utils/errors');

/**
 * Cloudinary integration without the SDK (keeps the serverless bundle small).
 *  - signed direct uploads (API secret never leaves the server)
 *  - Admin API verification of what was actually uploaded
 *  - signed delivery URLs for `authenticated` assets
 */
function createCloudinary(config, fetchImpl = fetch) {
  const { cloudName, apiKey, apiSecret } = config.cloudinary;
  const enabled = Boolean(cloudName && apiKey && apiSecret);
  const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

  function signParams(params) {
    const str = Object.keys(params)
      .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
      .sort()
      .map((k) => `${k}=${params[k]}`)
      .join('&');
    return sha1(str + apiSecret);
  }

  function ensure() {
    if (!enabled) throw new AppError(503, 'media_unavailable', 'Media storage is not configured on this server');
  }

  async function admin(method, path, query) {
    ensure();
    const url = `https://api.cloudinary.com/v1_1/${cloudName}${path}${query ? `?${query}` : ''}`;
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { Authorization: `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString('base64')}` },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new AppError(502, 'media_provider_unavailable', 'Media storage is unreachable');
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new AppError(502, 'media_provider_error', 'Media storage returned an error');
    return res.json();
  }

  return {
    enabled,
    signParams,
    authorizeUpload({ publicId, resourceType, deliveryType }) {
      ensure();
      const timestamp = Math.floor(Date.now() / 1000);
      const toSign = { public_id: publicId, timestamp, type: deliveryType };
      return {
        url: `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`,
        fields: { ...toSign, api_key: apiKey, signature: signParams(toSign) },
        expiresAt: new Date((timestamp + 3600) * 1000).toISOString(),
      };
    },
    /** Returns the real asset metadata, or null when nothing was uploaded under that id. */
    async verifyAsset({ resourceType, deliveryType, publicId }) {
      const path = `/resources/${resourceType}/${deliveryType}/${publicId.split('/').map(encodeURIComponent).join('/')}`;
      const d = await admin('GET', path);
      if (!d) return null;
      return {
        bytes: d.bytes, format: d.format || null, version: d.version, width: d.width || null,
        height: d.height || null, duration: d.duration || null,
      };
    },
    async deleteAsset({ resourceType, deliveryType, publicId }) {
      await admin('DELETE', `/resources/${resourceType}/${deliveryType}`, `public_ids[]=${encodeURIComponent(publicId)}`);
    },
    /** Signed URL for `authenticated` assets; plain URL for public (`upload`) assets. */
    deliveryUrl({ resourceType, deliveryType, publicId, version, format, transformation }) {
      if (!enabled) return null;
      const source = format ? `${publicId}.${format}` : publicId;
      const parts = [`https://res.cloudinary.com/${cloudName}`, resourceType, deliveryType];
      if (deliveryType === 'authenticated') {
        const toSign = [transformation, source].filter(Boolean).join('/');
        const sig = crypto.createHash('sha1').update(toSign + apiSecret).digest('base64')
          .replace(/\+/g, '-').replace(/\//g, '_').slice(0, 8);
        parts.push(`s--${sig}--`);
      }
      if (transformation) parts.push(transformation);
      if (version) parts.push(`v${version}`);
      parts.push(source);
      return parts.join('/');
    },
  };
}

module.exports = { createCloudinary };
