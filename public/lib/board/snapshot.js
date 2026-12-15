import { ROSTER_STATE } from "../kinds.js";
import { evolveTicket } from "./evolution.js";
import { identityOf, ticketOrder } from "./identity.js";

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

const roles = (value) => ({ worker: value?.worker ?? null, parent: value?.parent ?? null });
export const copyLinks = (links, enabled) => ({
  stale: !enabled || Boolean(links?.stale),
  state: links?.state ?? "unknown",
  current: structuredClone(roles(links?.current)),
  historical: structuredClone(roles(links?.historical)),
  targets: enabled && !links?.stale ? structuredClone(roles(links?.targets)) : { worker: null, parent: null },
});

/** Convert a published A1 board into detached, rule-ready display values. */
export function adaptBoard(board) {
  if (!board || typeof board !== "object") throw new TypeError("board must be an object");
  const roster = structuredClone(board.roster ?? { state: ROSTER_STATE.EMPTY, publishedAt: null, stale: true });
  const sources = structuredClone(board.sources ?? {});
  const paired = roster.state === ROSTER_STATE.PAIRED;
  const pairedFresh = isFreshPair(board);
  const linksFresh = pairedFresh && sources.sessions?.ok && !sources.sessions?.stale;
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
      ...evolveTicket(t),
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
    latestSettlements: structuredClone(board.latestSettlements ?? { tasks: null, peek: null }),
    clients,
    tickets,
    terminalEvidence,
  };
}
