import { ROSTER_STATE } from "../kinds.js";
import { evolveTicket } from "./evolution.js";
import { identityOf, ticketOrder } from "./identity.js";

export const CONNECTION = Object.freeze({
  LOADING: "loading",
  CONNECTED: "connected",
  DISCONNECTED: "disconnected",
});

export const FRESHNESS = Object.freeze({
  FRESH: "fresh",
  EXPIRED: "expired",
  PROVISIONAL: "provisional",
  RETAINED: "retained",
  EMPTY: "empty",
});

export const sameGeneration = (a, b) => Boolean(a && b && a.instanceId === b.instanceId && a.sequence === b.sequence);

/** Accept a roster generation without mutating the caller's tracker. */
export function acceptGeneration(tracker, { instanceId, sequence }) {
  const previous = tracker?.generation;
  const superseded = tracker?.superseded ?? [];
  if (
    superseded.includes(instanceId) ||
    (previous && previous.instanceId === instanceId && sequence < previous.sequence)
  )
    return null;
  const generation = { instanceId, sequence };
  return {
    repeated: sameGeneration(previous, generation),
    tracker: {
      generation,
      superseded: previous && previous.instanceId !== instanceId ? [...superseded, previous.instanceId] : superseded,
    },
  };
}

export const isFreshSource = (source) =>
  source?.ok === true && source.stale === false && Number.isFinite(source.settledAt) && Number.isFinite(source.dataAt);

export const isFreshPair = (board) =>
  board?.roster?.state === ROSTER_STATE.PAIRED &&
  board.roster.stale === false &&
  Number.isFinite(board.roster.publishedAt) &&
  isFreshSource(board.sources?.tasks) &&
  isFreshSource(board.sources?.peek);

// Keep the display detached from wire extensions. Each copied field here is scalar.
const copyFields = (record, fields) =>
  Object.fromEntries(fields.filter((field) => Object.hasOwn(record, field)).map((field) => [field, record[field]]));
const roles = (value, fields) => ({
  worker: value?.worker == null ? null : copyFields(value.worker, fields),
  parent: value?.parent == null ? null : copyFields(value.parent, fields),
});
export const copyLinks = (links, enabled) => ({
  stale: !enabled || Boolean(links?.stale),
  state: links?.state ?? "unknown",
  current: roles(links?.current, ["cwSessionId", "label", "claudeSessionId", "surfaceRef"]),
  historical: roles(links?.historical, ["cwSessionId", "label"]),
  targets: roles(enabled && !links?.stale ? links?.targets : null, ["surfaceRef", "expectedSessionId", "bindingId"]),
});

/** Convert a published A1 board into detached, rule-ready display values. */
export function adaptBoard(board) {
  if (!board || typeof board !== "object") throw new TypeError("board must be an object");
  const { state = ROSTER_STATE.EMPTY, publishedAt = null, stale = true } = board.roster ?? {};
  const roster = { state, publishedAt, stale };
  const sources = Object.fromEntries(
    Object.entries(copyFields(board.sources ?? {}, ["tasks", "peek", "status", "sessions"])).map(([name, source]) => [
      name,
      source && copyFields(source, ["ok", "attemptAt", "settledAt", "okAt", "dataAt", "stale", "error"]),
    ]),
  );
  const paired = roster.state === ROSTER_STATE.PAIRED;
  const pairedFresh = isFreshPair(board);
  const linksFresh = pairedFresh && isFreshSource(sources.sessions);
  const freshness = pairedFresh
    ? FRESHNESS.FRESH
    : paired
      ? FRESHNESS.EXPIRED
      : roster.state === ROSTER_STATE.PROVISIONAL
        ? FRESHNESS.PROVISIONAL
        : roster.state === ROSTER_STATE.RETAINED
          ? FRESHNESS.RETAINED
          : FRESHNESS.EMPTY;
  const clients = (board.clients ?? []).map((client) => ({
    name: client.name,
    attention: client.attention,
    laneCap: client.laneCap,
    tag: client.tag,
    detail: [...(client.detail ?? [])],
    tickets: (client.tickets ?? []).map((t) => ({
      ...evolveTicket(
        copyFields(t, [
          "ticketId",
          "client",
          "status",
          "stage",
          "stageHighWater",
          "attempts",
          "lane",
          "live",
          "ageMin",
          "idleMin",
          "recommend",
          "reason",
          "prState",
        ]),
      ),
      links: copyLinks(t.links, linksFresh),
    })),
  }));
  const tickets = clients.flatMap((c) => c.tickets);
  const terminalEvidence = (board.terminalEvidence ?? [])
    .map((row) => ({
      ...identityOf(row),
      status: row.status,
      disposition: row.disposition ?? null,
    }))
    .sort(ticketOrder);
  return {
    generation: { instanceId: board.instanceId, sequence: board.sequence },
    freshness,
    roster,
    maxAgeMs: board.maxAgeMs,
    tickSeconds: board.tickSeconds,
    sources,
    latestSettlements: Object.fromEntries(
      ["tasks", "peek"].map((name) => {
        const result = board.latestSettlements?.[name];
        return [name, result == null ? null : copyFields(result, ["ok", "attemptAt", "settledAt", "error"])];
      }),
    ),
    clients,
    tickets,
    terminalEvidence,
  };
}
