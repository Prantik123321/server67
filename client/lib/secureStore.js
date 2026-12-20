'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Persists the session encrypted with the OS credential store (Electron safeStorage / Windows DPAPI).
 * If encryption is unavailable nothing is written: the user simply signs in again next launch.
 */
function createSecureStore({ safeStorage, dir, file = 'session.bin' }) {
  const target = path.join(dir, file);
  return {
    canPersist: () => safeStorage.isEncryptionAvailable(),
    save(obj) {
      if (!safeStorage.isEncryptionAvailable()) return false;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(target, safeStorage.encryptString(JSON.stringify(obj)), { mode: 0o600 });
      return true;
    },
    load() {
      try {
        if (!safeStorage.isEncryptionAvailable() || !fs.existsSync(target)) return null;
        return JSON.parse(safeStorage.decryptString(fs.readFileSync(target)));
      } catch {
        this.clear();
        return null;
      }
    },
    clear() {
      try {
        fs.rmSync(target, { force: true });
      } catch {
        /* nothing to remove */
      }
    },
  };
}

module.exports = { createSecureStore };
