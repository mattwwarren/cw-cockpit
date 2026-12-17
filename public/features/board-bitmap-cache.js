const windowAllowance = { budget: 64 * 1024 * 1024, bytes: 0 };

// A reservation remains charged until the decoder settles, including after abort.
export function createBoardBitmapCache({ budget = undefined, allowance = windowAllowance } = {}) {
  const usage = budget === undefined ? allowance : { budget, bytes: 0 };
  const ready = new Map();
  let disposed = false;

  function drop(path) {
    const entry = ready.get(path);
    if (!entry) return;
    ready.delete(path);
    entry.bitmap.close();
    usage.bytes -= entry.cost;
  }

  return {
    get: (path) => ready.get(path)?.bitmap,
    get bytes() {
      return usage.bytes;
    },
    retain(paths) {
      for (const path of ready.keys()) if (!paths.has(path)) drop(path);
    },
    reserve(path, cost) {
      if (disposed || cost > usage.budget - usage.bytes) return null;
      usage.bytes += cost;
      let settled = false;
      return (bitmap, keep) => {
        if (settled) throw new Error("bitmap reservation already settled");
        settled = true;
        if (keep && bitmap && !disposed) {
          drop(path);
          ready.set(path, { bitmap, cost });
        } else {
          bitmap?.close();
          usage.bytes -= cost;
        }
      };
    },
    dispose() {
      disposed = true;
      for (const path of ready.keys()) drop(path);
    },
  };
}
