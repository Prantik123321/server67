'use strict';

const fs = require('fs');
const path = require('path');

/** Validates and normalises the API base URL. https is mandatory except for loopback development. */
function normalizeApiBase(value) {
  if (typeof value !== 'string') return null;
  let u;
  try {
    u = new URL(value.trim());
  } catch {
    return null;
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Resolution order (first valid wins):
 *  1. NODESHARE_API_BASE_URL environment variable
 *  2. nodeshare.config.json next to the portable EXE
 *  3. config.json in the user data directory
 *  4. build-config.json embedded at build time (from API_BASE_URL)
 */
function resolveConfig({ env = process.env, exeDir, userDataDir, appDir }) {
  const sources = [
    ['environment', { apiBaseUrl: env.NODESHARE_API_BASE_URL }],
    ['exe-adjacent file', readJson(path.join(exeDir || '.', 'nodeshare.config.json'))],
    ['user data file', readJson(path.join(userDataDir || '.', 'config.json'))],
    ['build-time config', readJson(path.join(appDir, 'build-config.json'))],
  ];
  for (const [source, cfg] of sources) {
    const apiBaseUrl = normalizeApiBase(cfg?.apiBaseUrl);
    if (apiBaseUrl) return { apiBaseUrl, source, error: null };
  }
  return {
    apiBaseUrl: null,
    source: null,
    error: 'No valid server URL is configured. Set API_BASE_URL when building, or create nodeshare.config.json next to the EXE.',
  };
}

module.exports = { normalizeApiBase, resolveConfig };
