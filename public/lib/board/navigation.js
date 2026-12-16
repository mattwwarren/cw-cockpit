import { agentMatch, isClaudeIdentity } from "../claude-agent.js";
import { POLL_STATUS } from "../kinds.js";
import { keyOf } from "./identity.js";
import { isAuthoritativeBoard } from "./list.js";
import { isFreshSource } from "./snapshot.js";

export { agentMatch };
export const splitPlacement = (width, divider, minimum) =>
  Number.isFinite(width) && width - divider >= minimum * 2 ? "split" : "tab";

/** Classify the last accepted board evidence before reporting an activation failure. */
export function boardRefreshProblem(boardPoll, now = performance.now()) {
  if (boardPoll?.outcome?.status !== POLL_STATUS.SUCCESS) return "unavailable";
  const { board, generatedAt, requestStartedAt } = boardPoll.latest ?? {};
  if (!board) return "unavailable";
  const sources = [board.sources?.tasks, board.sources?.peek, board.sources?.sessions];
  if (sources.some((source) => source?.ok !== true)) return "unavailable";
  // The feed retains the previous pair until both sources settle again.
  for (const name of ["tasks", "peek"]) {
    const latest = board.latestSettlements?.[name];
    const paired = board.sources[name];
    if (latest?.ok !== true || latest.attemptAt !== paired.attemptAt || latest.settledAt !== paired.settledAt)
      return "unavailable";
  }
  if (board.roster?.stale === true || sources.some((source) => source?.stale === true)) return "stale";
  if (
    !isAuthoritativeBoard(board, boardPoll.outcome) ||
    !sources.every(isFreshSource) ||
    !Number.isFinite(generatedAt) ||
    !Number.isFinite(requestStartedAt) ||
    !Number.isFinite(board.maxAgeMs) ||
    sources.some((source) => source.settledAt < source.dataAt || generatedAt < source.dataAt)
  )
    return "unavailable";
  // The server generated this response after the request started. Charging the
  // full elapsed time also covers delivery and parsing without using the client wall clock.
  const elapsed = Math.max(0, now - requestStartedAt);
  return sources.some((source) => generatedAt - source.dataAt + elapsed >= board.maxAgeMs) ? "stale" : null;
}

/** Return a currently published, non-expired role target for one composite board key. */
export function verifiedRoleTarget(boardPoll, ticketKey, role, now = performance.now()) {
  if (boardRefreshProblem(boardPoll, now)) return null;
  const { board } = boardPoll.latest;
  const ticket = (board.clients ?? [])
    .flatMap((client) => client.tickets ?? [])
    .find((item) => keyOf(item.ticketId, item.client) === ticketKey);
  const target = ticket?.links?.targets?.[role];
  const identity = ticket?.links?.current?.[role];
  if (
    !identity ||
    ticket.links?.stale !== false ||
    !isClaudeIdentity(target?.surfaceRef, target?.expectedSessionId) ||
    target.expectedSessionId !== identity.claudeSessionId
  )
    return null;
  return {
    ...target,
    label: identity.label,
    cwSessionId: identity.cwSessionId,
    role,
    key: ticketKey,
    generation: board.instanceId,
    sequence: board.sequence,
  };
}
