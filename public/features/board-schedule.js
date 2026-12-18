const frameSeconds = 1 / 30;

// Both deadlines and the injected clock use monotonic seconds.
export function createBoardSchedule({
  now,
  draw,
  prepare = (_at) => Infinity,
  canDraw = () => true,
  request = (fn, seconds) => window.setTimeout(fn, Math.ceil(seconds * 1000)),
  cancel = (id) => window.clearTimeout(id),
}) {
  let visible = false;
  let epoch = 0;
  let pending = null;
  let lastDraw = -Infinity;
  let disposed = false;

  function clear() {
    if (!pending) return;
    cancel(pending.id);
    pending = null;
  }

  function queue(next) {
    if (!visible || !Number.isFinite(next)) return;
    const at = Math.max(next, lastDraw + frameSeconds);
    if (pending?.at <= at) return;
    clear();
    const entered = epoch;
    const handle = { at };
    pending = handle;
    handle.id = request(
      () => {
        if (entered !== epoch || pending !== handle) return;
        pending = null;
        if (!visible || !canDraw()) return;
        if (now() < at) {
          queue(at);
          return;
        }
        lastDraw = now();
        const deadline = prepare(lastDraw);
        queue(Math.min(draw(lastDraw), deadline));
      },
      Math.max(0, at - now()),
    );
  }

  function setVisible(value) {
    if (disposed || visible === value) return;
    visible = value;
    epoch++;
    clear();
    if (visible) queue(now());
  }
  return {
    setVisible,
    invalidate: () => queue(now()),
    dispose() {
      setVisible(false);
      disposed = true;
    },
  };
}
