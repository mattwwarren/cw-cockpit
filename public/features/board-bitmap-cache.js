const windowAllowance = { budget: 64 * 1024 * 1024, bytes: 0 };
const retryPools = new WeakMap();

// A reservation remains charged until the decoder settles, including after abort.
export function createBoardBitmapCache({ budget = undefined, allowance = windowAllowance } = {}) {
  const usage = budget === undefined ? allowance : { budget, bytes: 0 };
  if (!retryPools.has(usage)) retryPools.set(usage, { unsettledBytes: 0, waiters: new Set() });
  const pool = retryPools.get(usage);
  const ready = new Map();
  let disposed = false;
  const canWait = (cost) => !disposed && cost <= usage.budget - usage.bytes + pool.unsettledBytes;
  const wakeWaiters = () => {
    for (const wake of pool.waiters) wake();
  };

  function drop(path) {
    const entry = ready.get(path);
    if (!entry) return;
    ready.delete(path);
    entry.bitmap.close();
    usage.bytes -= entry.cost;
  }

  function reserve(path, cost) {
    if (disposed || cost > usage.budget - usage.bytes) return null;
    usage.bytes += cost;
    pool.unsettledBytes += cost;
    let settled = false;
    return (bitmap, keep) => {
      if (settled) throw new Error("bitmap reservation already settled");
      settled = true;
      pool.unsettledBytes -= cost;
      if (keep && bitmap && !disposed) {
        drop(path);
        ready.set(path, { bitmap, cost });
      } else {
        bitmap?.close();
        usage.bytes -= cost;
      }
      wakeWaiters();
    };
  }

  return {
    get: (path) => ready.get(path)?.bitmap,
    get bytes() {
      return usage.bytes;
    },
    retain(paths) {
      let evicted = false;
      for (const path of ready.keys()) {
        if (paths.has(path)) continue;
        drop(path);
        evicted = true;
      }
      if (evicted) wakeWaiters();
    },
    waitForRelease(path, cost, retry) {
      // Any unsettled reservation may still return its charged bytes.
      if (!canWait(cost)) return null;
      const wake = () => {
        const settle = reserve(path, cost);
        if (!settle && canWait(cost)) return;
        pool.waiters.delete(wake);
        retry(settle);
      };
      pool.waiters.add(wake);
      return () => pool.waiters.delete(wake);
    },
    reserve,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const path of ready.keys()) drop(path);
      wakeWaiters();
    },
  };
}
