// Strict identity and liveness rules used by verified board actions and PTY guards.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SURFACE_RE = /^[0-9a-f]{8}$/;
/** @param {unknown} value @returns {value is string} */
export const isClaudeSessionId = (value) => typeof value === "string" && UUID_RE.test(value);
/** @param {unknown} value @returns {value is string} */
export const isClaudeSurfaceRef = (value) => typeof value === "string" && SURFACE_RE.test(value);
/** @param {unknown} surfaceRef @param {unknown} sessionId */
export const isClaudeIdentity = (surfaceRef, sessionId) =>
  isClaudeSurfaceRef(surfaceRef) && isClaudeSessionId(sessionId);
export const PTY_IDENTITY_QUERY_KEY = "expectedSessionId";
export const AGENT_MATCH = Object.freeze({
  LIVE: "live",
  CHANGED: "changed",
  AMBIGUOUS: "ambiguous",
  UNAVAILABLE: "unavailable",
  UNSUPPORTED: "unsupported",
  ENDED: "ended",
});
/** @typedef {{ id?: unknown, kind?: unknown, sessionId?: unknown, state?: string, status?: string }} ClaudeAgent */
/** @typedef {typeof AGENT_MATCH.AMBIGUOUS | typeof AGENT_MATCH.UNAVAILABLE} IdentityProblem */
/**
 * @typedef {{state: IdentityProblem | typeof AGENT_MATCH.CHANGED} |
 *   {state: typeof AGENT_MATCH.UNAVAILABLE | typeof AGENT_MATCH.UNSUPPORTED |
 *     typeof AGENT_MATCH.ENDED | typeof AGENT_MATCH.LIVE, agent: ClaudeAgent}} AgentMatch
 */
/** @param {ClaudeAgent | null | undefined} agent */
export const stateOf = (agent) => agent?.state ?? agent?.status ?? "unknown";
/** @param {ClaudeAgent | null | undefined} agent */
export const isAttachable = (agent) => agent?.kind === "background" && typeof agent.id === "string";

export const AGENT_STATE = Object.freeze({
  WORKING: "working",
  BUSY: "busy",
  BLOCKED: "blocked",
  NEEDS_INPUT: "needs_input",
  DONE: "done",
  STOPPED: "stopped",
});
const { WORKING, BUSY, BLOCKED, NEEDS_INPUT, DONE, STOPPED } = AGENT_STATE;
/** @type {ReadonlySet<string>} */
const LIVE = new Set([WORKING, BUSY, BLOCKED, NEEDS_INPUT]);
/** @param {string} state */
export const isAgentEnded = (state) => state === DONE || state === STOPPED;

/** Count matching short IDs before considering status, kind, or full identity.
 * @param {unknown} agents @param {unknown} surfaceRef
 * @returns {{agent: ClaudeAgent, sessionId: string, problem: null} |
 *   {agent: null, sessionId: undefined, problem: IdentityProblem}}
 */
export function lookupAgentIdentity(agents, surfaceRef) {
  if (!isClaudeSurfaceRef(surfaceRef)) return { agent: null, sessionId: undefined, problem: AGENT_MATCH.UNAVAILABLE };
  const matches = Array.isArray(agents)
    ? /** @type {ClaudeAgent[]} */ (agents).filter((agent) => agent?.id === surfaceRef)
    : [];
  if (matches.length !== 1)
    return {
      agent: null,
      sessionId: undefined,
      problem: matches.length ? AGENT_MATCH.AMBIGUOUS : AGENT_MATCH.UNAVAILABLE,
    };
  const agent = matches[0];
  if (!isClaudeSessionId(agent.sessionId))
    return { agent: null, sessionId: undefined, problem: AGENT_MATCH.UNAVAILABLE };
  return { agent, sessionId: agent.sessionId, problem: null };
}

/** @param {unknown} agents @param {unknown} surfaceRef @param {unknown} expectedSessionId @returns {AgentMatch} */
export function agentMatch(agents, surfaceRef, expectedSessionId) {
  if (!isClaudeSessionId(expectedSessionId)) return { state: AGENT_MATCH.UNAVAILABLE };
  const { agent, sessionId, problem } = lookupAgentIdentity(agents, surfaceRef);
  if (problem) return { state: problem };
  if (sessionId !== expectedSessionId) return { state: AGENT_MATCH.CHANGED };
  if (!isAttachable(agent)) return { state: AGENT_MATCH.UNSUPPORTED, agent };
  const status = stateOf(agent);
  if (isAgentEnded(status)) return { state: AGENT_MATCH.ENDED, agent };
  if (!LIVE.has(status)) return { state: AGENT_MATCH.UNAVAILABLE, agent };
  return { state: AGENT_MATCH.LIVE, agent };
}
