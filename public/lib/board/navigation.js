import { agentMatch } from "../claude-agent.js";
import { keyOf } from "./identity.js";
import { isAuthoritativeBoard } from "./list.js";
import { isFreshSource } from "./snapshot.js";

export { agentMatch };
export const splitPlacement = (width, divider, minimum) =>
  Number.isFinite(width) && width - divider >= minimum * 2 ? "split" : "tab";

/** Classify the last accepted board evidence before reporting an activation failure. */
export function boardRefreshProblem(boardPoll, now = performance.now()) {
  if (boardPoll?.outcome?.status !== "success") return "unavailable";
  const board = boardPoll.latest?.board;
  if (!board) return "unavailable";
  const sources = [board.sources?.tasks, board.sources?.peek, board.sources?.sessions];
  if (board.roster?.stale === true || sources.some((source) => source?.stale === true)) return "stale";
  if (!sources.every(isFreshSource)) return "unavailable";
  const receivedAt = boardPoll.latest.receivedAt;
  if (
    !Number.isFinite(receivedAt) ||
    !Number.isFinite(board.maxAgeMs) ||
    sources.some((source) => source.settledAt - source.dataAt + now - receivedAt >= board.maxAgeMs)
  )
    return "stale";
  return null;
}

/** Return a currently published, non-expired role target for one composite board key. */
export function verifiedRoleTarget(boardPoll, ticketKey, role, now = performance.now()) {
  const board = boardPoll?.latest?.board;
  const outcome = boardPoll?.outcome;
  if (!board || !isAuthoritativeBoard(board, outcome) || !isFreshSource(board.sources?.sessions)) return null;
  const sourceTimes = ["tasks", "peek", "sessions"].map((name) => board.sources?.[name]);
  const receivedAt = boardPoll.latest.receivedAt;
  if (
    sourceTimes.some(
      (source) =>
        !isFreshSource(source) ||
        !Number.isFinite(receivedAt) ||
        source.settledAt < source.dataAt ||
        source.settledAt - source.dataAt + now - receivedAt >= board.maxAgeMs,
    )
  )
    return null;
  const ticket = (board.clients ?? [])
    .flatMap((client) => client.tickets ?? [])
    .find((item) => keyOf(item.ticketId, item.client) === ticketKey);
  const target = ticket?.links?.targets?.[role];
  const identity = ticket?.links?.current?.[role];
  if (!target || !identity || ticket.links?.stale !== false || target.expectedSessionId !== identity.claudeSessionId)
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
