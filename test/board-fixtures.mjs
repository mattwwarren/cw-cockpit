import { evolveTicket } from "../public/lib/board/evolution.js";

export const ticket = (overrides = {}) =>
  evolveTicket({
    ticketId: "63",
    client: "cockpit",
    status: "running",
    stage: "impl",
    stageHighWater: "impl",
    attempts: 0,
    lane: null,
    live: false,
    ageMin: 0,
    idleMin: 0,
    recommend: "WAIT",
    reason: "",
    prState: null,
    links: {
      stale: true,
      state: "unknown",
      current: { worker: null, parent: null },
      historical: { worker: null, parent: null },
      targets: { worker: null, parent: null },
    },
    ...overrides,
  });
export const clock = (initial = 0) => {
  let value = initial;
  return {
    now: () => value,
    set: (n) => {
      value = n;
    },
    advance: (n) => {
      value += n;
    },
  };
};
export function board({
  sequence = 1,
  instanceId = "instance-a",
  tickets = [],
  terminalEvidence = [],
  at = sequence * 10,
  freshness = "fresh",
} = {}) {
  const clients = [...new Set(tickets.map((t) => t.client))].map((name) => ({
    name,
    attention: "fine",
    laneCap: false,
    tag: null,
    detail: [],
    tickets: tickets.filter((t) => t.client === name),
  }));
  const sources = Object.fromEntries(
    ["tasks", "peek", "status", "sessions"].map((name) => [
      name,
      {
        ok: true,
        stale: freshness !== "fresh" && name !== "sessions",
        error: null,
        attemptAt: at,
        settledAt: at,
        okAt: at,
        dataAt: at,
      },
    ]),
  );
  return {
    instanceId,
    sequence,
    roster: { state: "paired", publishedAt: at, stale: freshness !== "fresh" },
    maxAgeMs: 60000,
    sources,
    clients,
    terminalEvidence,
  };
}
