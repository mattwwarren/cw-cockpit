import { evolveTicket } from "./evolution.js";
import { identityOf, ticketOrder } from "./identity.js";

export const FRESHNESS = Object.freeze({
  FRESH: "fresh",
  EXPIRED: "expired",
  PROVISIONAL: "provisional",
  RETAINED: "retained",
  EMPTY: "empty",
});

const ROSTER_STATE = Object.freeze({
  PAIRED: "paired",
  PROVISIONAL: "provisional",
  RETAINED: "retained",
  EMPTY: "empty",
});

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
  const pairedFresh =
    paired &&
    roster.stale === false &&
    Number.isFinite(roster.publishedAt) &&
    ["tasks", "peek"].every(
      (name) =>
        sources[name]?.ok &&
        !sources[name]?.stale &&
        Number.isFinite(sources[name]?.settledAt) &&
        Number.isFinite(sources[name]?.dataAt),
    );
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
