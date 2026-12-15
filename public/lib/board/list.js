// Window-side projection for retained board rows and remembered client gates.
import { ATTENTION, ROSTER_STATE } from "../kinds.js";
import { keyOf, ticketOrder } from "./identity.js";
import { FRESHNESS, isFreshPair, isFreshSource, sameGeneration } from "./snapshot.js";

export const isAuthoritativeBoard = (board, outcome) => outcome?.status === "success" && isFreshPair(board);

const copyState = (previous) => ({
  rows: new Map(previous?.rows),
  gates: previous?.gates ?? new Map(),
  gateGeneration: previous?.gateGeneration ?? null,
  authoritativeGeneration: previous?.authoritativeGeneration ?? null,
  latest: previous?.latest ?? null,
  outcome: previous?.outcome ?? { status: "unsettled", requestOrdinal: null, error: null },
  departed: [],
});

function rememberRoles(old, ticket, ordinal, board) {
  const roles = { ...(old?.roles ?? {}) };
  const links = ticket.links;
  const sessions = board.sources?.sessions;
  const fresh = isFreshPair(board) && isFreshSource(sessions) && links?.stale === false;
  for (const role of ["parent", "worker"]) {
    if (fresh) {
      const value = links.current?.[role];
      roles[role] =
        value?.label?.trim() && value.cwSessionId?.trim()
          ? { value: { label: value.label, cwSessionId: value.cwSessionId }, ordinal, generation: board.instanceId }
          : { value: null, ordinal, generation: board.instanceId };
    } else if (!roles[role]) {
      const current = links?.current?.[role];
      const historical = links?.historical?.[role];
      const value =
        current?.label && current?.cwSessionId
          ? current
          : historical?.label && historical?.cwSessionId
            ? historical
            : null;
      if (value)
        roles[role] = {
          value: { label: value.label, cwSessionId: value.cwSessionId },
          ordinal: null,
          generation: null,
        };
    }
  }
  return roles;
}

/**
 * Update retained ticket membership and Status gates from one accepted poll.
 * Ticket-source diagnostics never grant membership or departure authority.
 */
export function projectBoardList(previous, { board, outcome, selectedKey = null }) {
  const next = copyState(previous);
  next.outcome = outcome ?? next.outcome;
  if (outcome?.status !== "success" || !board) return next;
  const repeated = sameGeneration(next.latest, board);
  next.latest = board;
  const ordinal = outcome.requestOrdinal;
  const replaceMembership = isFreshPair(board) && !sameGeneration(next.authoritativeGeneration, board);
  const incoming = new Map();
  for (const client of board.clients ?? []) {
    for (const ticket of client.tickets ?? []) {
      const key = keyOf(ticket.ticketId, ticket.client);
      incoming.set(key, {
        key,
        ticket,
        generation: { instanceId: board.instanceId, sequence: board.sequence },
        roles: rememberRoles(next.rows.get(key), ticket, ordinal, board),
      });
    }
  }
  if (replaceMembership) {
    for (const [key, row] of next.rows) {
      if (!incoming.has(key) && key === selectedKey)
        next.departed.push({ key, ticketId: row.ticket.ticketId, client: row.ticket.client });
    }
    next.rows = incoming;
    next.authoritativeGeneration = { instanceId: board.instanceId, sequence: board.sequence };
  } else {
    for (const [key, row] of incoming) {
      if (!repeated || next.rows.has(key)) next.rows.set(key, row);
    }
  }

  const status = board.sources?.status;
  const gateGeneration = JSON.stringify([board.instanceId, status?.dataAt, status?.settledAt]);
  if (isFreshSource(status) && gateGeneration !== next.gateGeneration) {
    const gates = new Map();
    for (const client of board.clients ?? []) {
      if (client.attention !== ATTENTION.FINE || client.laneCap || client.tag != null || client.detail?.length)
        gates.set(client.name, {
          name: client.name,
          attention: client.attention,
          laneCap: client.laneCap,
          tag: client.tag,
          detail: [...client.detail],
        });
    }
    next.gates = gates;
    next.gateGeneration = gateGeneration;
  }
  return next;
}

export function waiting(frame, key) {
  const display = frame?.display;
  if (
    frame?.connection !== "connected" ||
    !display?.generation ||
    display.freshness !== FRESHNESS.FRESH ||
    frame.ruleGeneration?.instanceId !== display.generation.instanceId ||
    !display.tickets?.some((ticket) => ticket.key === key)
  )
    return "Unavailable";
  const entry = frame.waitByKey?.get(key);
  if (!entry) return "Unavailable";
  return { none: "None", egg: "Egg", transit: "Transit", backlog: "Backlog" }[entry.kind] ?? "Unavailable";
}

export function boardStatus(board, outcome, rows = []) {
  if (outcome?.status === "failure") return `Disconnected: ${outcome.error}`;
  if (!board) return "Loading";
  const labels = { tasks: "Tasks", peek: "Queue peek" };
  const sourceLines = [];
  const paired = board.roster?.state === ROSTER_STATE.PAIRED;
  let degraded = false;
  for (const name of ["tasks", "peek"]) {
    const source = board.sources?.[name];
    const diagnostic = board.latestSettlements?.[name];
    const missingTimestamps = paired && (!Number.isFinite(source?.settledAt) || !Number.isFinite(source?.dataAt));
    degraded ||= missingTimestamps;
    if (diagnostic?.ok === false || (source?.settledAt !== null && source?.ok === false)) {
      const error = diagnostic?.ok === false ? diagnostic.error : source?.error;
      sourceLines.push(`${labels[name]} unavailable${error ? `: ${error}` : ""}`);
      degraded = true;
    } else if (source && source.ok === false && source.settledAt === null) sourceLines.push(`${labels[name]} loading`);
    else if (source?.ok && missingTimestamps) {
      sourceLines.push("Data timestamps unavailable");
    } else if (source?.ok && source.stale) sourceLines.push(`${labels[name]} · Stale`);
  }
  const count = rows.length;
  const fresh = isFreshPair(board);
  const retainedOnly = count > 0 && !fresh && (!paired || !board.clients?.some((client) => client.tickets?.length));
  if (degraded) {
    const retained = retainedOnly || rows.some((row) => row.stale) ? " · Showing last known tickets." : "";
    return `${count ? "Partial data" : "Ticket data unavailable"}${retained}${sourceLines.length ? ` · ${sourceLines.join(" · ")}` : ""}`;
  }
  if (retainedOnly)
    return `Partial data · Showing last known tickets.${sourceLines.length ? ` ${sourceLines.join(" · ")}` : ""}`;
  if (paired && !fresh) return `Stale data${sourceLines.length ? ` · ${sourceLines.join(" · ")}` : ""}`;
  if (!count && sourceLines.some((line) => line.endsWith(" loading")))
    return `Loading${sourceLines.length ? ` · ${sourceLines.join(" · ")}` : ""}`;
  if (!count && paired) return "No active tickets.";
  if (!count) return `Ticket data unavailable${sourceLines.length ? ` · ${sourceLines.join(" · ")}` : ""}`;
  return "";
}

export function listRows(state) {
  const current = isAuthoritativeBoard(state?.latest, state?.outcome);
  return [...(state?.rows?.values() ?? [])]
    .map((row) => ({ ...row, stale: !current || !sameGeneration(row.generation, state.latest) }))
    .sort((a, b) => ticketOrder(a.ticket, b.ticket));
}
export const clientStatusIsFresh = (state) =>
  state?.outcome?.status === "success" && isFreshSource(state.latest?.sources?.status);

export function listClients(state) {
  const stale = !clientStatusIsFresh(state);
  return [...(state?.gates?.values() ?? [])].map((gate) => ({ ...gate, stale }));
}
