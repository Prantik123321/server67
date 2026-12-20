// Polling sync engine (Vercel has no persistent sockets): single-flight, adaptive interval, exponential backoff, reconnect handling.

export function createSyncEngine({
  api, store, onFresh = () => {}, onReconnect = async () => {}, fullRefresh = async () => {}, onAuthLost = () => {},
  intervals = { foreground: 2500, background: 10000, maxBackoff: 30000 },
  timers = { setTimeout: (...a) => setTimeout(...a), clearTimeout: (...a) => clearTimeout(...a) },
  isVisible = () => true, isOnline = () => true, random = Math.random,
}) {
  let running = false; let timer = null; let inflight = false; let failures = 0;

  const delayAfterFailure = (retryAfter) => {
    const base = Math.min(intervals.maxBackoff, 2000 * 2 ** (failures - 1));
    return Math.max(retryAfter ? retryAfter * 1000 : 0, base * (0.8 + random() * 0.4));
  };

  async function tick() {
    if (!running || inflight) return;
    inflight = true;
    let next = isVisible() ? intervals.foreground : intervals.background;
    try {
      if (!isOnline()) {
        store.setConnection('offline');
        next = intervals.background;
      } else {
        const wasOffline = store.state.connection !== 'online';
        const res = await api.sync(store.state.cursor);
        failures = 0;
        if (res.truncated) {
          await fullRefresh();
          store.state.cursor = res.cursor;
        } else {
          onFresh(store.applySync(res));
        }
        store.setConnection('online');
        if (wasOffline) await onReconnect();
      }
    } catch (e) {
      if (e?.status === 401) { // the http layer already tried a token refresh
        running = false;
        onAuthLost(e);
      } else {
        failures += 1;
        store.setConnection(e?.isNetwork ? 'offline' : 'degraded');
        next = delayAfterFailure(e?.retryAfter);
      }
    } finally {
      inflight = false;
      if (running) timer = timers.setTimeout(tick, next);
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      failures = 0;
      timer = timers.setTimeout(tick, 0);
    },
    stop() {
      running = false;
      timers.clearTimeout(timer);
    },
    /** Poll immediately (window focus, network back online, after sending). */
    poke() {
      if (!running || inflight) return;
      timers.clearTimeout(timer);
      timer = timers.setTimeout(tick, 0);
    },
    tick,
    get failures() { return failures; },
  };
}
