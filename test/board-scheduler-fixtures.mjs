import { clock } from "./board-fixtures.mjs";

export function scheduleFixture() {
  const time = clock();
  const queued = new Map();
  const canceled = new Map();
  const counts = { scheduled: 0, canceled: 0, delivered: 0 };
  return {
    ...time,
    counts,
    queued,
    request(fn, delay) {
      const id = ++counts.scheduled;
      queued.set(id, { fn, at: time.now() + delay });
      return id;
    },
    cancel(id) {
      if (queued.has(id)) {
        counts.canceled++;
        canceled.set(id, queued.get(id));
        queued.delete(id);
      }
    },
    deliver() {
      for (const [id, entry] of [...queued]) {
        if (entry.at > time.now()) continue;
        queued.delete(id);
        counts.delivered++;
        entry.fn();
      }
    },
    deliverStale() {
      for (const entry of canceled.values()) entry.fn();
      canceled.clear();
    },
  };
}
