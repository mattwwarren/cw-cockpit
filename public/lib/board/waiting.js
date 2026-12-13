import { isEgg } from "./evolution.js";
import { keyOf, ticketOrder } from "./identity.js";

export const WAIT_KIND = Object.freeze({ NONE: "none", EGG: "egg", TRANSIT: "transit", BACKLOG: "backlog" });

export const DEFAULT_TRANSIT_SECONDS = 150;
export const waitThreshold = (tickSeconds = 30) => Math.max(DEFAULT_TRANSIT_SECONDS, tickSeconds + 1);
export function validateTick(tickSeconds) {
  if (typeof tickSeconds !== "number" || !Number.isFinite(tickSeconds) || tickSeconds <= 0)
    throw new RangeError("tickSeconds must be finite and positive");
}

export function createWaitLedger() {
  let stamps = new Map();
  let settled = new Map();
  let previousBacklog = [];
  const previousBacklogOf = () => previousBacklog.map((x) => ({ ...x }));
  function commit(tickets, now, threshold, baseline = false) {
    const before = previousBacklogOf();
    const nextStamps = new Map();
    const nextSettled = new Map();
    const backlog = [];
    for (const ticket of tickets) {
      const key = keyOf(ticket.ticketId, ticket.client);
      let since = null;
      /** @type {(typeof WAIT_KIND)[keyof typeof WAIT_KIND]} */
      let kind = WAIT_KIND.NONE;
      if (ticket.status === "pending") {
        const prior = stamps.get(key);
        since = !baseline && prior?.stage === ticket.stage ? prior.since : now;
        nextStamps.set(key, { stage: ticket.stage, since });
        if (isEgg(ticket)) kind = WAIT_KIND.EGG;
        else kind = now - since >= threshold ? WAIT_KIND.BACKLOG : WAIT_KIND.TRANSIT;
      }
      const identity = { key, ticketId: ticket.ticketId, client: ticket.client };
      nextSettled.set(key, { kind, since, stage: ticket.stage, status: ticket.status });
      if (kind === WAIT_KIND.BACKLOG) backlog.push(identity);
    }
    backlog.sort(ticketOrder);
    stamps = nextStamps;
    settled = nextSettled;
    previousBacklog = backlog;
    return { previousBacklog: before, currentBacklog: backlog.map((x) => ({ ...x })) };
  }
  const get = (key) => {
    const value = settled.get(key);
    return value ? Object.freeze({ kind: value.kind, since: value.since }) : undefined;
  };
  const reset = () => {
    stamps = new Map();
    settled = new Map();
    previousBacklog = [];
  };
  return { commit, get, reset, previousBacklog: previousBacklogOf };
}
