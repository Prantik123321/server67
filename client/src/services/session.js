// Holds the current session in memory and mirrors it to the OS-encrypted store exposed by the preload bridge.
export function createSessionStore(bridge) {
  let current = null;
  return {
    get: () => current,
    async load() {
      try {
        current = (await bridge?.load()) || null;
      } catch {
        current = null;
      }
      return current;
    },
    async set(s) {
      current = s;
      try {
        await bridge?.save(s);
      } catch (e) {
        console.warn('Session could not be persisted:', e.message);
      }
    },
    async clear() {
      current = null;
      try {
        await bridge?.clear();
      } catch {
        /* nothing persisted */
      }
    },
  };
}
