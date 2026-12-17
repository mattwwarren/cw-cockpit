// A reservation remains charged until the decoder settles, including after abort.
export function createBoardBitmapCache({ budget = 64 * 1024 * 1024 } = {}) {
  const ready = new Map();
  let bytes = 0;
  let disposed = false;

  function drop(path) {
    const entry = ready.get(path);
    if (!entry) return;
    ready.delete(path);
    bytes -= entry.cost;
    entry.bitmap.close();
  }

  return {
    get: (path) => ready.get(path)?.bitmap,
    get bytes() {
      return bytes;
    },
    retain(paths) {
      for (const path of ready.keys()) if (!paths.has(path)) drop(path);
    },
    reserve(path, cost) {
      if (disposed || cost > budget - bytes) return null;
      bytes += cost;
      let settled = false;
      return (bitmap, keep) => {
        if (settled) throw new Error("bitmap reservation already settled");
        settled = true;
        if (keep && bitmap && !disposed) {
          drop(path);
          ready.set(path, { bitmap, cost });
        } else {
          bytes -= cost;
          bitmap?.close();
        }
      };
    },
    dispose() {
      disposed = true;
      for (const path of ready.keys()) drop(path);
    },
  };
}
