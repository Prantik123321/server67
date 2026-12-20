'use strict';
// Writes build-config.json (embedded in the EXE) from the API_BASE_URL environment variable / .env file.
const fs = require('fs');
const path = require('path');
const { normalizeApiBase } = require('../lib/config');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
const raw = process.env.API_BASE_URL || '';
const apiBaseUrl = normalizeApiBase(raw);
if (!apiBaseUrl) {
  console.error(`API_BASE_URL is missing or invalid ("${raw ? 'invalid value' : 'not set'}"). It must be an https:// URL (http:// only for localhost).`);
  process.exit(1);
}
fs.writeFileSync(path.join(__dirname, '..', 'build-config.json'), `${JSON.stringify({ apiBaseUrl }, null, 2)}\n`);
console.log(`build-config.json written (API: ${new URL(apiBaseUrl).origin})`);
