const windowAllowance = { budget: 64 * 1024 * 1024, bytes: 0 };
const retirements = new WeakMap();

// A reservation remains charged until the decoder settles, including after abort.
export function createBoardBitmapCache({ budget = undefined, allowance = windowAllowance } = {}) {
  const usage = budget === undefined ? allowance : { budget, bytes: 0 };
  if (!retirements.has(usage)) retirements.set(usage, { bytes: 0, waiters: new Set() });
  const retired = retirements.get(usage);
  const ready = new Map();
  let reserved = 0;
  let disposed = false;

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
    reserved += cost;
    let settled = false;
    return (bitmap, keep) => {
      if (settled) throw new Error("bitmap reservation already settled");
      settled = true;
      reserved -= cost;
      if (keep && bitmap && !disposed) {
        drop(path);
        ready.set(path, { bitmap, cost });
      } else {
        bitmap?.close();
        usage.bytes -= cost;
      }
      if (disposed) {
        retired.bytes -= cost;
        for (const wake of retired.waiters) wake();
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
      // Only another pane's outstanding decode can defer a budget miss.
      if (disposed || !retired.bytes || cost > usage.budget - usage.bytes + retired.bytes) return null;
      const wake = () => {
        const settle = reserve(path, cost);
        if (!settle && retired.bytes > 0) return;
        retired.waiters.delete(wake);
        retry(settle);
      };
      retired.waiters.add(wake);
      return () => retired.waiters.delete(wake);
    },
    reserve,
    dispose() {
      if (disposed) return;
      disposed = true;
      retired.bytes += reserved;
      for (const path of ready.keys()) drop(path);
    },
  };
}
