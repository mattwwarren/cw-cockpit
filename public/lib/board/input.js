// DOM-free validation for the shared agent and cw HTTP boundaries.
import { isAttachable, keyOf } from "../sessions.js";

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const finite = (value) => typeof value === "number" && Number.isFinite(value);
const str = (value) => typeof value === "string";
const nullable = (value, check) => value === null || check(value);
const stages = ["harden", "plan", "impl", "review", "finalize"];
const attention = ["blocked", "needs_you", "fine"];
const recommends = ["WAIT", "PEEK", "STOP"];
const terminal = ["completed", "failed", "cancelled"];

function ticketIssue(ticket, path, board) {
  if (!record(ticket)) return `${path}: expected object`;
  for (const key of ["ticketId", "client"])
    if (!str(ticket[key]) || !ticket[key].trim()) return `${path}.${key}: expected nonempty string`;
  for (const key of ["status", "reason"]) if (!str(ticket[key])) return `${path}.${key}: expected string`;
  if (!recommends.includes(ticket.recommend)) return `${path}.recommend: invalid value`;
  if (typeof ticket.live !== "boolean") return `${path}.live: expected boolean`;
  if (!nullable(ticket.stage, (v) => stages.includes(v))) return `${path}.stage: invalid value`;
  if (
    board
      ? !nullable(ticket.stageHighWater, (v) => stages.includes(v))
      : ticket.stageHighWater !== undefined && !nullable(ticket.stageHighWater, (v) => stages.includes(v))
  )
    return `${path}.stageHighWater: invalid value`;
  if (!nullable(ticket.lane, str) || !nullable(ticket.prState, str)) return `${path}: invalid nullable string`;
  if (!(board ? nullable(ticket.attempts, finite) : finite(ticket.attempts)) || !finite(ticket.idleMin))
    return `${path}: invalid numeric metric`;
  if (board ? !nullable(ticket.ageMin, finite) : ticket.ageMin !== undefined && !finite(ticket.ageMin))
    return `${path}.ageMin: invalid metric`;
  if (
    !board &&
    (!str(ticket.reason) ||
      (ticket.session !== undefined && !nullable(ticket.session, str)) ||
      (ticket.surface !== undefined && !nullable(ticket.surface, str)))
  )
    return `${path}: invalid session or reason field`;
  return null;
}

function boardIssue(board) {
  const path = "board";
  if (!record(board)) return `${path}: expected object`;
  if (!str(board.instanceId) || !board.instanceId.trim()) return `${path}.instanceId: expected nonempty string`;
  if (!Number.isSafeInteger(board.sequence) || board.sequence < 0)
    return `${path}.sequence: expected nonnegative safe integer`;
  if (!finite(board.maxAgeMs) || board.maxAgeMs <= 0 || !finite(board.tickSeconds) || board.tickSeconds <= 0)
    return `${path}: invalid timing configuration`;
  if (
    !record(board.roster) ||
    !["empty", "provisional", "retained", "paired"].includes(board.roster.state) ||
    typeof board.roster.stale !== "boolean"
  )
    return `${path}.roster: invalid shape`;
  if (board.roster.state === "paired" ? !finite(board.roster.publishedAt) : !nullable(board.roster.publishedAt, finite))
    return `${path}.roster.publishedAt: invalid timestamp`;
  if (!record(board.sources)) return `${path}.sources: expected object`;
  for (const name of ["tasks", "peek", "status", "sessions"]) {
    const source = board.sources[name];
    if (
      !record(source) ||
      typeof source.ok !== "boolean" ||
      typeof source.stale !== "boolean" ||
      !nullable(source.error, str)
    )
      return `${path}.sources.${name}: invalid source metadata`;
    for (const field of ["attemptAt", "settledAt", "okAt", "dataAt"])
      if (!nullable(source[field], finite)) return `${path}.sources.${name}.${field}: invalid timestamp`;
  }
  if (!record(board.latestSettlements)) return `${path}.latestSettlements: expected object`;
  for (const name of ["tasks", "peek"]) {
    const result = board.latestSettlements[name];
    if (
      result !== null &&
      (!record(result) ||
        typeof result.ok !== "boolean" ||
        !finite(result.attemptAt) ||
        !finite(result.settledAt) ||
        !nullable(result.error, str))
    )
      return `${path}.latestSettlements.${name}: invalid diagnostic`;
  }
  if (!Array.isArray(board.clients)) return `${path}.clients: expected array`;
  const clients = new Set();
  const identities = new Set();
  for (const [i, client] of board.clients.entries()) {
    const at = `${path}.clients[${i}]`;
    if (!record(client) || !str(client.name) || !client.name || clients.has(client.name))
      return `${at}.name: invalid or duplicate client`;
    clients.add(client.name);
    if (
      !attention.includes(client.attention) ||
      typeof client.laneCap !== "boolean" ||
      !nullable(client.tag, str) ||
      !Array.isArray(client.detail) ||
      !client.detail.every(str) ||
      !Array.isArray(client.tickets)
    )
      return `${at}: invalid client fields`;
    for (const [j, ticket] of client.tickets.entries()) {
      const tp = `${at}.tickets[${j}]`;
      const issue = ticketIssue(ticket, tp, true);
      if (issue) return issue;
      if (ticket.client !== client.name) return `${tp}.client: does not match client`;
      const key = JSON.stringify([ticket.ticketId, ticket.client]);
      if (identities.has(key)) return `${tp}: duplicate ticket identity`;
      identities.add(key);
      if (!record(ticket.links)) return `${tp}.links: expected object`;
      const links = ticket.links;
      if (typeof links.stale !== "boolean" || !str(links.state)) return `${tp}.links: invalid metadata`;
      for (const kind of ["current", "historical", "targets"]) {
        if (!record(links[kind])) return `${tp}.links.${kind}: expected object`;
        for (const role of ["parent", "worker"]) {
          const value = links[kind][role];
          if (value === null) continue;
          if (!record(value)) return `${tp}.links.${kind}.${role}: invalid value`;
          if (kind === "targets") {
            if (!["surfaceRef", "expectedSessionId", "bindingId"].every((key) => str(value[key])))
              return `${tp}.links.targets.${role}: invalid target`;
          } else if (
            !str(value.label) ||
            !str(value.cwSessionId) ||
            (kind === "current" && (!nullable(value.claudeSessionId, str) || !nullable(value.surfaceRef, str)))
          )
            return `${tp}.links.${kind}.${role}: invalid identity`;
        }
      }
    }
  }
  if (!Array.isArray(board.terminalEvidence)) return `${path}.terminalEvidence: expected array`;
  for (const [i, row] of board.terminalEvidence.entries())
    if (
      !record(row) ||
      !str(row.ticketId) ||
      !row.ticketId ||
      !str(row.client) ||
      !row.client ||
      !terminal.includes(row.status) ||
      !nullable(row.disposition, str)
    )
      return `${path}.terminalEvidence[${i}]: invalid evidence`;
  return null;
}

export function agentsInputIssue(value) {
  if (!Array.isArray(value)) return "agents: expected array";
  for (const [i, row] of value.entries()) {
    const path = `agents[${i}]`;
    if (!record(row)) return `${path}: expected object`;
    for (const key of ["id", "kind", "state", "status", "name", "sessionId", "cwd"])
      if (row[key] != null && !str(row[key])) return `${path}.${key}: expected string`;
    if (row.pid != null && !finite(row.pid)) return `${path}.pid: expected finite number`;
    if (row.id == null && !((str(row.sessionId) && row.sessionId.trim()) || (row.sessionId == null && finite(row.pid))))
      return `${path}: missing usable fallback identity`;
    if (isAttachable(row) && !str(row.id)) return `${path}.id: invalid attach identity`;
    try {
      if (!keyOf(row)) return `${path}: missing identity`;
    } catch {
      return `${path}: missing identity`;
    }
  }
  return null;
}

export function cwInputIssue(value) {
  if (!record(value) || typeof value.ready !== "boolean" || typeof value.stale !== "boolean" || !record(value.sources))
    return "cw: invalid envelope";
  for (const [name, source] of Object.entries(value.sources)) {
    if (
      !record(source) ||
      typeof source.ok !== "boolean" ||
      (source.error !== undefined && !nullable(source.error, str)) ||
      (source.okAt !== undefined && !nullable(source.okAt, finite))
    )
      return `cw.sources.${name}: invalid source`;
  }
  if (value.clientNames !== undefined && (!Array.isArray(value.clientNames) || !value.clientNames.every(str)))
    return "cw.clientNames: expected string array";
  if (value.clientNamesStale !== undefined && typeof value.clientNamesStale !== "boolean")
    return "cw.clientNamesStale: expected boolean";
  if (value.generatedAt !== undefined && !str(value.generatedAt)) return "cw.generatedAt: expected string";
  if (!Array.isArray(value.clients)) return "cw.clients: expected array";
  for (const [i, client] of value.clients.entries()) {
    if (
      !record(client) ||
      !str(client.name) ||
      !client.name.trim() ||
      !attention.includes(client.attention) ||
      (client.laneCap !== undefined && typeof client.laneCap !== "boolean") ||
      (client.tag !== undefined && !nullable(client.tag, str)) ||
      !Array.isArray(client.detail) ||
      !client.detail.every(str) ||
      !Array.isArray(client.tickets)
    )
      return `cw.clients[${i}]: invalid client`;
    for (const [j, ticket] of client.tickets.entries()) {
      const issue = ticketIssue(ticket, `cw.clients[${i}].tickets[${j}]`, false);
      if (issue) return issue;
      if (ticket.client !== client.name) return `cw.clients[${i}].tickets[${j}].client: does not match client`;
    }
  }
  return null;
}

export function settleAgentsPoll(previous, settlement) {
  const requestOrdinal = settlement.requestOrdinal;
  if (!Number.isSafeInteger(requestOrdinal) || requestOrdinal <= (previous.watermark ?? 0))
    return { ...previous, publishAgents: false, tryRestore: false };
  const issue = settlement.error ? null : agentsInputIssue(settlement.body);
  const error = settlement.error || issue;
  const next = error
    ? {
        ...previous,
        watermark: requestOrdinal,
        agentsOk: false,
        agentsSettled: true,
        agentPoll: { status: "failure", requestOrdinal, error },
      }
    : {
        ...previous,
        watermark: requestOrdinal,
        agents: settlement.body,
        agentsOk: true,
        agentsSettled: true,
        agentPoll: { status: "success", requestOrdinal, error: null },
      };
  return { ...next, publishAgents: true, tryRestore: true };
}

export function settleCwPoll(previous, settlement) {
  const requestOrdinal = settlement.requestOrdinal;
  if (!Number.isSafeInteger(requestOrdinal) || requestOrdinal <= (previous.watermark ?? 0))
    return { ...previous, renderRail: false, publishBoard: false };
  let cw = previous.cw;
  let boardPoll = previous.boardPoll;
  let railError = settlement.error ?? null;
  if (!railError) railError = cwInputIssue(settlement.body);
  if (railError) {
    cw = {
      ...cw,
      ready: false,
      stale: true,
      clientNamesStale: true,
      sources: { ...(cw?.sources ?? {}), cockpit: { ok: false, error: railError } },
    };
    boardPoll = {
      ...boardPoll,
      status: "failure",
      requestOrdinal,
      error: railError,
      outcome: { status: "failure", requestOrdinal, error: railError },
      latest: boardPoll?.latest ?? null,
    };
    return {
      ...previous,
      watermark: requestOrdinal,
      cw,
      boardPoll,
      cwPoll: { status: "failure", requestOrdinal, error: railError },
      renderRail: true,
      publishBoard: true,
    };
  }
  const { board, ...rail } = settlement.body;
  cw = rail;
  const issue = boardIssue(board);
  if (issue)
    boardPoll = {
      ...boardPoll,
      status: "failure",
      requestOrdinal,
      error: issue,
      outcome: { status: "failure", requestOrdinal, error: issue },
      latest: boardPoll?.latest ?? null,
    };
  else {
    const accepted = boardPoll?.latest?.board;
    const activeInstance = boardPoll?.activeInstance ?? accepted?.instanceId ?? null;
    const superseded = new Set(boardPoll?.supersededInstances ?? []);
    const ignoredInstance = superseded.has(board.instanceId);
    const regressed =
      activeInstance === board.instanceId &&
      accepted?.instanceId === board.instanceId &&
      board.sequence < accepted.sequence;
    if (!ignoredInstance && !regressed) {
      if (activeInstance && activeInstance !== board.instanceId) superseded.add(activeInstance);
      boardPoll = {
        status: "success",
        requestOrdinal,
        error: null,
        outcome: { status: "success", requestOrdinal, error: null },
        latest: { requestOrdinal, board },
        activeInstance: board.instanceId,
        supersededInstances: [...superseded],
      };
    }
  }
  const publishBoard =
    (boardPoll?.requestOrdinal === requestOrdinal && boardPoll?.status === "failure") ||
    boardPoll?.latest?.requestOrdinal === requestOrdinal;
  return {
    ...previous,
    watermark: requestOrdinal,
    cw,
    boardPoll,
    cwPoll: { status: "success", requestOrdinal, error: null },
    renderRail: true,
    publishBoard,
  };
}

export { boardIssue };
