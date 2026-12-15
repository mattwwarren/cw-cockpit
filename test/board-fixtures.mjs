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
    tickSeconds: 30,
    latestSettlements: { tasks: null, peek: null },
    sources,
    clients,
    terminalEvidence,
  };
}

/** @param {unknown[]} [rows] */
export const agentsResponse = (rows = [{ id: "worker-1", kind: "background", cwd: "/workspace" }]) => rows;

export const cwResponse = (boardValue = board()) => ({
  ready: true,
  stale: false,
  clientNamesStale: false,
  generatedAt: new Date(0).toISOString(),
  clientNames: [],
  sources: {
    tasks: { ok: true, okAt: 0, error: null },
    peek: { ok: true, okAt: 0, error: null },
    status: { ok: true, okAt: 0, error: null },
    sessions: { ok: true, okAt: 0, error: null },
  },
  clients: [],
  board: boardValue,
});

export function linkedBoardResponse(sequence) {
  const identity = (label, role) => ({
    label,
    cwSessionId: `cw-${role}`,
    claudeSessionId: `daemon-${role}-secret`,
    surfaceRef: `surface-${role}-secret`,
  });
  const linked = ticket({
    ticketId: "64",
    client: "alpha",
    links: {
      stale: false,
      state: "matched",
      current: { parent: identity("Orchestrator One", "parent"), worker: identity("Worker One", "worker") },
      historical: { parent: null, worker: null },
      targets: { parent: null, worker: null },
    },
  });
  const snapshot = board({ sequence, tickets: [linked] });
  Object.assign(snapshot.clients[0], {
    attention: "blocked",
    laneCap: true,
    tag: "maintenance",
    detail: ["operator hold"],
  });
  return cwResponse(snapshot);
}
