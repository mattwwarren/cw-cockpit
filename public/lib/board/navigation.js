import { agentMatch, isClaudeIdentity } from "../claude-agent.js";
import { POLL_STATUS } from "../kinds.js";
import { keyOf } from "./identity.js";
import { isAuthoritativeBoard } from "./list.js";
import { isFreshSource } from "./snapshot.js";

export { agentMatch };
export const splitPlacement = (width, divider, minimum) =>
  Number.isFinite(width) && width - divider >= minimum * 2 ? "split" : "tab";
export const BOARD_REFRESH = Object.freeze({
  STALE: "stale",
  UNAVAILABLE: "unavailable",
  UNPAIRED: "unpaired",
  CHANGED: "changed",
});

/** Classify the last accepted board evidence before reporting an activation failure. */
export function boardRefreshProblem(boardPoll, now = performance.now()) {
  if (boardPoll?.outcome?.status !== POLL_STATUS.SUCCESS) return BOARD_REFRESH.UNAVAILABLE;
  const { board, generatedAt, requestStartedAt } = boardPoll.latest ?? {};
  if (!board) return BOARD_REFRESH.UNAVAILABLE;
  const sources = [board.sources?.tasks, board.sources?.peek, board.sources?.sessions];
  if (sources.some((source) => source?.ok !== true)) return BOARD_REFRESH.UNAVAILABLE;
  // A successful newer settlement can leave the previous pair on display while its partner refreshes.
  let unpaired = false;
  for (const name of ["tasks", "peek"]) {
    const latest = board.latestSettlements?.[name];
    const paired = board.sources[name];
    if (latest?.ok !== true || latest.attemptAt < paired.attemptAt || latest.settledAt < paired.settledAt)
      return BOARD_REFRESH.UNAVAILABLE;
    unpaired ||= latest.attemptAt !== paired.attemptAt || latest.settledAt !== paired.settledAt;
  }
  if (board.roster?.stale === true || sources.some((source) => source?.stale === true)) return BOARD_REFRESH.STALE;
  if (
    !isAuthoritativeBoard(board, boardPoll.outcome) ||
    !sources.every(isFreshSource) ||
    !Number.isFinite(generatedAt) ||
    !Number.isFinite(requestStartedAt) ||
    !Number.isFinite(board.maxAgeMs) ||
    sources.some((source) => source.settledAt < source.dataAt || generatedAt < source.dataAt)
  )
    return BOARD_REFRESH.UNAVAILABLE;
  // The server generated this response after the request started. Charging the
  // full elapsed time also covers delivery and parsing without using the client wall clock.
  const elapsed = Math.max(0, now - requestStartedAt);
  if (sources.some((source) => generatedAt - source.dataAt + elapsed >= board.maxAgeMs)) return BOARD_REFRESH.STALE;
  return unpaired ? BOARD_REFRESH.UNPAIRED : null;
}

/** The binding represented by a ticket's role control. Authority and freshness are checked separately. */
export function observedRoleTarget(ticket, role, generation) {
  const target = ticket?.links?.targets?.[role];
  const identity = ticket?.links?.current?.[role];
  if (
    !identity?.cwSessionId?.trim() ||
    ticket.links?.stale !== false ||
    !isClaudeIdentity(target?.surfaceRef, target?.expectedSessionId) ||
    target.expectedSessionId !== identity.claudeSessionId ||
    target.surfaceRef !== identity.surfaceRef
  )
    return null;
  return {
    ...target,
    label: identity.label,
    cwSessionId: identity.cwSessionId,
    role,
    key: keyOf(ticket.ticketId, ticket.client),
    generation: generation.instanceId,
    sequence: generation.sequence,
  };
}

/** Return the current role observation for one composite board key. */
export function boardRoleTarget(board, ticketKey, role) {
  const ticket = (board?.clients ?? [])
    .flatMap((client) => client.tickets ?? [])
    .find((item) => keyOf(item.ticketId, item.client) === ticketKey);
  return observedRoleTarget(ticket, role, board);
}

/** Return a currently published, non-expired role target for one composite board key. */
export function verifiedRoleTarget(boardPoll, ticketKey, role, now = performance.now()) {
  return boardRefreshProblem(boardPoll, now) ? null : boardRoleTarget(boardPoll.latest.board, ticketKey, role);
}
