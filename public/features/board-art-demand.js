import { responseBytes } from "../lib/board/art-assets.js";
import { ticketOrder } from "../lib/board/identity.js";
import { CONNECTION, FRESHNESS } from "../lib/board/snapshot.js";

const interval = 15;
const maximum = 120;

export function eligibleArtRows(frame) {
  const display = frame?.display;
  if (frame?.connection !== CONNECTION.CONNECTED || display?.freshness !== FRESHNESS.FRESH) return [];
  if (
    !["tasks", "peek"].every((name) => {
      const source = display.sources[name],
        latest = display.latestSettlements[name];
      return latest?.ok === true && latest.attemptAt === source.attemptAt && latest.settledAt === source.settledAt;
    })
  )
    return [];
  return [...display.tickets].sort(ticketOrder);
}

function uuid(random) {
  const bytes = random(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

async function readReady(response) {
  const bytes = await responseBytes(response, "application/json", 1024 * 1024, null);
  const { ready } = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (
    !Array.isArray(ready) ||
    ready.length > 64 ||
    ready.some(
      (entry) =>
        typeof entry?.client !== "string" ||
        typeof entry.ticketId !== "string" ||
        typeof entry.alias !== "string" ||
        !/^[a-f0-9]{16}$/.test(entry.alias),
    )
  )
    throw new Error("Invalid ready deliveries");
  return ready;
}

export function createArtDemand({
  query = "",
  now,
  random = (bytes) => crypto.getRandomValues(bytes),
  fetchArt = globalThis.fetch,
  capture,
  changed = () => {},
}) {
  let epoch = null;
  let next = -Infinity;
  let backoff = interval;

  function post(lease, visible, signal = undefined) {
    return fetchArt(`/api/board-art/demand?${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lease, visible }),
      redirect: "error",
      keepalive: !visible,
      signal,
    });
  }
  function release(old) {
    void post(old.lease, false)
      .then(
        (response) => response.body?.cancel(),
        () => {},
      )
      .catch(() => {});
  }
  function retire() {
    if (!epoch) return;
    const old = epoch;
    epoch = null;
    old.controller?.abort();
    release(old);
  }
  async function renew(current) {
    const deliver = capture();
    current.controller = new AbortController();
    next = now() + interval;
    try {
      const entries = await readReady(await post(current.lease, true, current.controller.signal));
      if (epoch !== current) return;
      await deliver(entries, () => epoch === current);
      if (epoch !== current) return;
      backoff = interval;
      next = now() + interval;
    } catch {
      if (epoch === current) {
        next = now() + backoff;
        backoff = Math.min(maximum, backoff * 2);
      }
    } finally {
      current.controller = null;
      if (epoch !== current) release(current);
      changed();
    }
  }

  return {
    service(eligible) {
      if (!eligible) {
        retire();
        next = -Infinity;
        backoff = interval;
        return Infinity;
      }
      if (now() < next) return next;
      if (epoch?.controller) {
        retire();
        next = now() + backoff;
        backoff = Math.min(maximum, backoff * 2);
        return next;
      }
      epoch ??= { lease: uuid(random), controller: null };
      void renew(epoch);
      return next;
    },
  };
}
