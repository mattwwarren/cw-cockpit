// DOM-free validation for the shared agent and cw HTTP boundaries.

import {
  ATTENTION,
  BOARD_ROLES,
  POLL_STATUS,
  RECOMMENDS,
  ROSTER_STATE,
  STAGES,
  TERMINAL_STATUSES,
  UNSETTLED_POLL,
} from "../kinds.js";
import { keyOf as agentKeyOf, isAttachable } from "../sessions.js";
import { isObject } from "../values.js";
import { keyOf } from "./identity.js";
import { projectBoardList } from "./list.js";
import { acceptGeneration } from "./snapshot.js";

export const CW_BOARD_QUERY = Object.freeze({ key: "board", omit: "0" });

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const str = (value) => typeof value === "string";
const nullable = (value, check) => value === null || check(value);
function ticketIssue(ticket, path, board) {
  if (!isObject(ticket)) return `${path}: expected object`;
  for (const key of ["ticketId", "client"])
    if (!str(ticket[key]) || !ticket[key].trim()) return `${path}.${key}: expected nonempty string`;
  for (const key of ["status", "reason"]) if (!str(ticket[key])) return `${path}.${key}: expected string`;
  if (!RECOMMENDS.includes(ticket.recommend)) return `${path}.recommend: invalid value`;
  if (typeof ticket.live !== "boolean") return `${path}.live: expected boolean`;
  if (!nullable(ticket.stage, (v) => STAGES.includes(v))) return `${path}.stage: invalid value`;
  if (
    board
      ? !nullable(ticket.stageHighWater, (v) => STAGES.includes(v))
      : ticket.stageHighWater !== undefined && !nullable(ticket.stageHighWater, (v) => STAGES.includes(v))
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
  if (!isObject(board)) return `${path}: expected object`;
  if (!str(board.instanceId) || !board.instanceId.trim()) return `${path}.instanceId: expected nonempty string`;
  if (!Number.isSafeInteger(board.sequence) || board.sequence < 0)
    return `${path}.sequence: expected nonnegative safe integer`;
  if (!finite(board.maxAgeMs) || board.maxAgeMs <= 0 || !finite(board.tickSeconds) || board.tickSeconds <= 0)
    return `${path}: invalid timing configuration`;
  if (
    !isObject(board.roster) ||
    !Object.values(ROSTER_STATE).includes(board.roster.state) ||
    typeof board.roster.stale !== "boolean"
  )
    return `${path}.roster: invalid shape`;
  if (
    board.roster.state === ROSTER_STATE.PAIRED
      ? !finite(board.roster.publishedAt)
      : !nullable(board.roster.publishedAt, finite)
  )
    return `${path}.roster.publishedAt: invalid timestamp`;
  if (!isObject(board.sources)) return `${path}.sources: expected object`;
  for (const name of ["tasks", "peek", "status", "sessions"]) {
    const source = board.sources[name];
    if (
      !isObject(source) ||
      typeof source.ok !== "boolean" ||
      typeof source.stale !== "boolean" ||
      !nullable(source.error, str)
    )
      return `${path}.sources.${name}: invalid source metadata`;
    for (const field of ["attemptAt", "settledAt", "okAt", "dataAt"])
      if (!nullable(source[field], finite)) return `${path}.sources.${name}.${field}: invalid timestamp`;
  }
  if (!isObject(board.latestSettlements)) return `${path}.latestSettlements: expected object`;
  for (const name of ["tasks", "peek"]) {
    const result = board.latestSettlements[name];
    if (
      result !== null &&
      (!isObject(result) ||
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
    if (!isObject(client) || !str(client.name) || !client.name || clients.has(client.name))
      return `${at}.name: invalid or duplicate client`;
    clients.add(client.name);
    if (
      !Object.values(ATTENTION).includes(client.attention) ||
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
      const key = keyOf(ticket.ticketId, ticket.client);
      if (identities.has(key)) return `${tp}: duplicate ticket identity`;
      identities.add(key);
      if (!isObject(ticket.links)) return `${tp}.links: expected object`;
      const links = ticket.links;
      if (typeof links.stale !== "boolean" || !str(links.state)) return `${tp}.links: invalid metadata`;
      for (const kind of ["current", "historical", "targets"]) {
        if (!isObject(links[kind])) return `${tp}.links.${kind}: expected object`;
        for (const role of BOARD_ROLES) {
          const value = links[kind][role];
          if (value === null) continue;
          if (!isObject(value)) return `${tp}.links.${kind}.${role}: invalid value`;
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
      !isObject(row) ||
      !str(row.ticketId) ||
      !row.ticketId ||
      !str(row.client) ||
      !row.client ||
      !TERMINAL_STATUSES.includes(row.status) ||
      !nullable(row.disposition, str)
    )
      return `${path}.terminalEvidence[${i}]: invalid evidence`;
  return null;
}

export function agentsInputIssue(value) {
  if (!Array.isArray(value)) return "agents: expected array";
  for (const [i, row] of value.entries()) {
    const path = `agents[${i}]`;
    if (!isObject(row)) return `${path}: expected object`;
    for (const key of ["id", "kind", "state", "status", "name", "sessionId", "cwd"])
      if (row[key] != null && !str(row[key])) return `${path}.${key}: expected string`;
    if (row.pid != null && !finite(row.pid)) return `${path}.pid: expected finite number`;
    if (row.id == null && !((str(row.sessionId) && row.sessionId.trim()) || (row.sessionId == null && finite(row.pid))))
      return `${path}: missing usable fallback identity`;
    if (isAttachable(row) && !str(row.id)) return `${path}.id: invalid attach identity`;
    try {
      if (!agentKeyOf(row)) return `${path}: missing identity`;
    } catch {
      return `${path}: missing identity`;
    }
  }
  return null;
}

export function cwInputIssue(value) {
  if (
    !isObject(value) ||
    typeof value.ready !== "boolean" ||
    typeof value.stale !== "boolean" ||
    !isObject(value.sources)
  )
    return "cw: invalid envelope";
  for (const [name, source] of Object.entries(value.sources)) {
    if (
      !isObject(source) ||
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
      !isObject(client) ||
      !str(client.name) ||
      !client.name.trim() ||
      !Object.values(ATTENTION).includes(client.attention) ||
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
        agentPoll: { status: POLL_STATUS.FAILURE, requestOrdinal, error },
      }
    : {
        ...previous,
        watermark: requestOrdinal,
        agents: settlement.body,
        agentsOk: true,
        agentsSettled: true,
        agentPoll: { status: POLL_STATUS.SUCCESS, requestOrdinal, error: null },
      };
  return { ...next, publishAgents: true, tryRestore: true };
}

export function settleCwPoll(previous, settlement, selectedKey = null) {
  const requestOrdinal = settlement.requestOrdinal;
  if (!Number.isSafeInteger(requestOrdinal) || requestOrdinal <= (previous.watermark ?? 0))
    return { ...previous, renderRail: false, publishBoard: false, notifyBoard: false };
  const railError = settlement.error || cwInputIssue(settlement.body);
  const { board, ...rail } = railError ? {} : settlement.body;
  const cw = railError
    ? {
        ...previous.cw,
        ready: false,
        stale: true,
        clientNamesStale: true,
        sources: { ...previous.cw?.sources, cockpit: { ok: false, error: railError } },
      }
    : rail;
  const result = {
    ...previous,
    watermark: requestOrdinal,
    cw,
    cwPoll: { status: railError ? POLL_STATUS.FAILURE : POLL_STATUS.SUCCESS, requestOrdinal, error: railError },
    renderRail: true,
    publishBoard: false,
    notifyBoard: false,
  };
  let boardPoll = previous.boardPoll;
  // Interpret omission using the request-time demand, even if the pane has since reopened.
  const omitted = settlement.boardRequired === false && !Object.hasOwn(settlement.body ?? {}, "board");
  if (omitted) {
    return {
      ...result,
      boardPoll: projectBoardList(boardPoll, { board: null, outcome: UNSETTLED_POLL }),
      notifyBoard: Boolean(boardPoll && boardPoll.outcome.status !== POLL_STATUS.UNSETTLED),
    };
  }
  let error = railError || boardIssue(board);
  const accepted = error ? null : acceptGeneration(boardPoll?.generationTracker, board);
  if (accepted) {
    try {
      boardPoll = projectBoardList(boardPoll, {
        board,
        outcome: { status: POLL_STATUS.SUCCESS, requestOrdinal, error: null },
        selectedKey,
      });
      boardPoll.generationTracker = accepted.tracker;
    } catch {
      error = "board: unable to project snapshot";
    }
  }
  if (error) {
    boardPoll = projectBoardList(boardPoll, {
      board: null,
      outcome: { status: POLL_STATUS.FAILURE, requestOrdinal, error },
    });
  }
  return {
    ...result,
    boardPoll,
    publishBoard: boardPoll?.outcome.requestOrdinal === requestOrdinal,
  };
}

export { boardIssue };
