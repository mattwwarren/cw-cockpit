// Window-side projection for retained board rows and remembered client gates.
import { ATTENTION, BOARD_ROLES, POLL_STATUS, ROSTER_STATE, UNSETTLED_POLL } from "../kinds.js";
import { keyOf, ticketOrder } from "./identity.js";
import { CONNECTION, FRESHNESS, isFreshPair, isFreshSource, sameGeneration } from "./snapshot.js";
import { WAIT_KIND } from "./waiting.js";

export const isAuthoritativeBoard = (board, outcome) => outcome?.status === POLL_STATUS.SUCCESS && isFreshPair(board);
const GATE_ROW_PREFIX = "gate:";
export const isGateRowKey = (key) => key.startsWith(GATE_ROW_PREFIX);

export const createBoardPoll = () => ({
  rows: new Map(),
  clients: new Map(),
  gateGeneration: null,
  authoritativeGeneration: null,
  generationTracker: null,
  latest: null,
  outcome: UNSETTLED_POLL,
  departed: [],
});

const WAIT_LABELS = {
  [WAIT_KIND.NONE]: "None",
  [WAIT_KIND.EGG]: "Egg",
  [WAIT_KIND.TRANSIT]: "Transit",
  [WAIT_KIND.BACKLOG]: "Backlog",
};

function rememberRoles(old, ticket, ordinal, board) {
  const roles = { ...(old?.roles ?? {}) };
  const links = ticket.links;
  const sessions = board.sources?.sessions;
  const fresh = isFreshPair(board) && isFreshSource(sessions) && links?.stale === false;
  for (const role of BOARD_ROLES) {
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
  const next = { ...(previous ?? createBoardPoll()), outcome, departed: [] };
  if (outcome.status !== POLL_STATUS.SUCCESS || !board) return next;
  const repeated = sameGeneration(next.latest?.board, board);
  const ordinal = outcome.requestOrdinal;
  next.latest = {
    requestOrdinal: ordinal,
    board,
    tickSeconds: board.tickSeconds,
  };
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
    next.rows = new Map(next.rows);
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
    next.clients = gates;
    next.gateGeneration = gateGeneration;
  }
  return next;
}

export function waiting(frame, key) {
  const display = frame?.display;
  if (
    frame?.connection !== CONNECTION.CONNECTED ||
    !display?.generation ||
    display.freshness !== FRESHNESS.FRESH ||
    frame.ruleGeneration?.instanceId !== display.generation.instanceId ||
    !display.tickets?.some((ticket) => ticket.key === key)
  )
    return "Unavailable";
  const entry = frame.waitByKey?.get(key);
  if (!entry) return "Unavailable";
  return WAIT_LABELS[entry.kind] ?? "Unavailable";
}

export function boardStatus(board, outcome, rows = []) {
  if (outcome?.status === POLL_STATUS.FAILURE) return `Disconnected: ${outcome.error}`;
  if (!board || outcome?.status === POLL_STATUS.UNSETTLED)
    return rows.length ? "Loading · Showing last known tickets." : "Loading";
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
  const board = state.latest?.board;
  const current = isAuthoritativeBoard(board, state.outcome);
  return [...(state?.rows?.values() ?? [])]
    .map((row) => ({ ...row, stale: !current || !sameGeneration(row.generation, board) }))
    .sort((a, b) => ticketOrder(a.ticket, b.ticket));
}
export const clientStatusIsFresh = (state) =>
  state.outcome.status === POLL_STATUS.SUCCESS && isFreshSource(state.latest?.board.sources?.status);

export function listClients(state) {
  const stale = !clientStatusIsFresh(state);
  return [...state.clients.values()].map((gate) => ({ ...gate, stale }));
}

export function projectListRows(tickets = [], clientGates = []) {
  const gates = new Map(clientGates.map((gate) => [gate.name, gate]));
  const rows = new Map(tickets.map((row) => [row.key, { ...row, gate: gates.get(row.ticket.client) }]));
  const clientsWithTickets = new Set(tickets.map(({ ticket }) => ticket.client));
  for (const [name, gate] of gates) {
    if (!clientsWithTickets.has(name)) rows.set(`${GATE_ROW_PREFIX}${name}`, { gate });
  }
  return rows;
}
