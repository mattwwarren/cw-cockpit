// Window-side projection for retained board rows and remembered client gates.
const identity = (ticket) => ticket.key ?? JSON.stringify([ticket.ticketId, ticket.client]);
const finite = (value) => typeof value === "number" && Number.isFinite(value);
const ticketSourcesFresh = (board) =>
  ["tasks", "peek"].every((name) => {
    const source = board?.sources?.[name];
    return source?.ok === true && source.stale === false && finite(source.settledAt) && finite(source.dataAt);
  });

export function isAuthoritativeBoard(board, outcome) {
  return (
    outcome?.status === "success" &&
    board?.roster?.state === "paired" &&
    board.roster.stale === false &&
    finite(board.roster.publishedAt) &&
    ticketSourcesFresh(board)
  );
}

const copyState = (previous) => ({
  rows: new Map([...(previous?.rows ?? [])].map(([key, row]) => [key, { ...row, roles: { ...row.roles } }])),
  gates: new Map([...(previous?.gates ?? [])].map(([key, gate]) => [key, { ...gate, detail: [...gate.detail] }])),
  gateGeneration: previous?.gateGeneration ?? null,
  latest: previous?.latest ?? null,
  outcome: previous?.outcome ?? { status: "unsettled", requestOrdinal: null, error: null },
  departed: [],
});

function rememberRoles(old, ticket, ordinal, board) {
  const roles = { ...(old?.roles ?? {}) };
  const links = ticket.links;
  const sessions = board.sources?.sessions;
  const fresh =
    board.roster?.state === "paired" &&
    board.roster.stale === false &&
    ticketSourcesFresh(board) &&
    sessions?.ok === true &&
    sessions.stale === false &&
    finite(sessions.dataAt) &&
    links?.stale === false;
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
  const priorGeneration = next.latest && `${next.latest.instanceId}:${next.latest.sequence}`;
  const currentGeneration = `${board.instanceId}:${board.sequence}`;
  const sameGeneration = priorGeneration === currentGeneration;
  next.latest = board;
  const ordinal = outcome.requestOrdinal;
  const authoritative = isAuthoritativeBoard(board, outcome);
  const diagnosticsFresh = ["tasks", "peek"].every((name) => board.latestSettlements?.[name]?.ok !== false);
  const rowsFresh = authoritative && diagnosticsFresh;
  const membershipAuthoritative = rowsFresh && !sameGeneration;
  const incoming = new Map();
  for (const client of board.clients ?? []) {
    for (const ticket of client.tickets ?? []) {
      const key = identity(ticket);
      incoming.set(key, {
        key,
        ticket,
        stale: !rowsFresh,
        roles: rememberRoles(next.rows.get(key), ticket, ordinal, board),
      });
    }
  }
  if (membershipAuthoritative) {
    for (const [key, row] of next.rows) {
      if (!incoming.has(key) && key === selectedKey)
        next.departed.push({ key, ticketId: row.ticket.ticketId, client: row.ticket.client });
    }
    next.rows = incoming;
  } else {
    for (const [key, row] of incoming) {
      const prior = next.rows.get(key);
      if (sameGeneration && !prior) continue;
      next.rows.set(key, { ...prior, ...row, stale: !rowsFresh });
    }
    if (!rowsFresh) for (const row of next.rows.values()) row.stale = true;
  }

  const status = board.sources?.status;
  const gateGeneration = `${board.instanceId}:${status?.dataAt}:${status?.okAt}`;
  if (
    status?.ok === true &&
    status.stale === false &&
    finite(status.dataAt) &&
    gateGeneration !== next.gateGeneration
  ) {
    const gates = new Map();
    for (const client of board.clients ?? []) {
      if (client.attention !== "fine" || client.laneCap || client.tag != null || client.detail?.length)
        gates.set(client.name, {
          name: client.name,
          attention: client.attention,
          laneCap: client.laneCap,
          tag: client.tag,
          detail: [...client.detail],
          stale: false,
        });
    }
    next.gates = gates;
    next.gateGeneration = gateGeneration;
  } else if (status?.ok !== true || status.stale !== false || !finite(status.dataAt)) {
    for (const gate of next.gates.values()) gate.stale = true;
  }
  return next;
}

export function waiting(frame, key) {
  const display = frame?.display;
  if (
    frame?.connection !== "connected" ||
    !display?.generation ||
    display.freshness !== "fresh" ||
    frame.ruleGeneration?.instanceId !== display.generation.instanceId ||
    ["tasks", "peek"].some((name) => display.latestSettlements?.[name]?.ok === false) ||
    !display.tickets?.some((ticket) => identity(ticket) === key)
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
  let degraded = false;
  for (const name of ["tasks", "peek"]) {
    const source = board.sources?.[name];
    const diagnostic = board.latestSettlements?.[name];
    if (diagnostic?.ok === false || (source?.settledAt !== null && source?.ok === false)) {
      const error = diagnostic?.ok === false ? diagnostic.error : source?.error;
      sourceLines.push(`${labels[name]} unavailable${error ? `: ${error}` : ""}`);
      degraded = true;
    } else if (source && source.ok === false && source.settledAt === null) sourceLines.push(`${labels[name]} loading`);
    else if (source?.ok && (!finite(source.settledAt) || !finite(source.dataAt))) {
      sourceLines.push("Data timestamps unavailable");
      degraded = true;
    }
  }
  const count = rows.length;
  const hasTicketFailure = degraded;
  if (hasTicketFailure) {
    const retained =
      count && (rows.some((row) => row.stale) || board.roster?.state !== "paired")
        ? " · Showing last known tickets."
        : "";
    return `${count ? "Partial data" : "Ticket data unavailable"}${retained}${sourceLines.length ? ` · ${sourceLines.join(" · ")}` : ""}`;
  }
  if (count && (board.roster?.state !== "paired" || board.roster.stale))
    return `Partial data · Showing last known tickets.${sourceLines.length ? ` ${sourceLines.join(" · ")}` : ""}`;
  if (!count && sourceLines.some((line) => line.endsWith(" loading")))
    return `Loading${sourceLines.length ? ` · ${sourceLines.join(" · ")}` : ""}`;
  if (board.roster?.stale) return `Stale data${sourceLines.length ? ` · ${sourceLines.join(" · ")}` : ""}`;
  if (!count && board.roster?.state === "paired") return "No active tickets.";
  if (!count) return `Ticket data unavailable${sourceLines.length ? ` · ${sourceLines.join(" · ")}` : ""}`;
  return "";
}

export function listRows(state) {
  return [...(state?.rows?.values() ?? [])];
}
export function listClients(state) {
  return [...(state?.gates?.values() ?? [])];
}
