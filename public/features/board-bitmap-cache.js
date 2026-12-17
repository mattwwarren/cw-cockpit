const windowAllowance = { budget: 64 * 1024 * 1024, bytes: 0 };
const retryPools = new WeakMap();

// A reservation remains charged until the decoder settles, including after abort.
export function createBoardBitmapCache({ budget = undefined, allowance = windowAllowance } = {}) {
  const usage = budget === undefined ? allowance : { budget, bytes: 0 };
  if (!retryPools.has(usage)) retryPools.set(usage, { reclaimableBytes: 0, waiters: new Set() });
  const pool = retryPools.get(usage);
  const ready = new Map();
  let reserved = 0;
  let disposed = false;
  const canWait = (cost) => !disposed && cost <= usage.budget - usage.bytes + pool.reclaimableBytes;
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

  function reserve(path, cost, claim = false) {
    if (disposed || cost > usage.budget - usage.bytes) return null;
    usage.bytes += cost;
    if (claim) pool.reclaimableBytes += cost;
    else reserved += cost;
    let settled = false;
    return (bitmap, keep) => {
      if (settled) throw new Error("bitmap reservation already settled");
      settled = true;
      if (!claim) reserved -= cost;
      if (keep && bitmap && !disposed) {
        drop(path);
        ready.set(path, { bitmap, cost });
      } else {
        bitmap?.close();
        usage.bytes -= cost;
      }
      if (claim || disposed) {
        pool.reclaimableBytes -= cost;
        wakeWaiters();
      }
    };
  }

  return {
    get: (path) => ready.get(path)?.bitmap,
    get bytes() {
      return usage.bytes;
    },
    retain(paths) {
      for (const path of ready.keys()) if (!paths.has(path)) drop(path);
    },
    waitForRetiredDecode(path, cost, retry) {
      // Retired decodes and provisional grants can both return their charged bytes.
      if (!canWait(cost)) return null;
      const wake = () => {
        const settle = reserve(path, cost, true);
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
      pool.reclaimableBytes += reserved;
      for (const path of ready.keys()) drop(path);
      wakeWaiters();
    },
  };
}
