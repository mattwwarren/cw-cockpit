// Strict identity and liveness rules used by verified board actions and PTY guards.
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const SURFACE_RE = /^[0-9a-f]{8}$/i;
/** @typedef {{ id?: unknown, kind?: unknown, sessionId?: unknown, state?: string, status?: string }} ClaudeAgent */
/** @param {ClaudeAgent | null | undefined} agent */
export const stateOf = (agent) => agent?.state ?? agent?.status ?? "unknown";
/** @param {ClaudeAgent | null | undefined} agent */
export const isAttachable = (agent) => agent?.kind === "background" && typeof agent.id === "string";

const LIVE = new Set(["working", "busy", "blocked", "needs_input"]);

/** Match short ids before considering status, kind, or UUID so duplicates always fail closed. */
/** @param {unknown} agents @param {unknown} surfaceRef @param {unknown} expectedSessionId */
export function agentMatch(agents, surfaceRef, expectedSessionId) {
  if (
    typeof surfaceRef !== "string" ||
    typeof expectedSessionId !== "string" ||
    !SURFACE_RE.test(surfaceRef) ||
    !UUID_RE.test(expectedSessionId)
  )
    return { state: "unavailable" };
  const matches = Array.isArray(agents)
    ? /** @type {ClaudeAgent[]} */ (agents).filter((agent) => agent?.id === surfaceRef)
    : [];
  if (matches.length !== 1) return { state: matches.length ? "ambiguous" : "unavailable" };
  const agent = matches[0];
  if (agent.sessionId !== expectedSessionId)
    return { state: typeof agent.sessionId === "string" && UUID_RE.test(agent.sessionId) ? "changed" : "unavailable" };
  if (agent.kind !== "background") return { state: "unsupported", agent };
  const status = stateOf(agent);
  if (status === "done" || status === "stopped") return { state: "ended", agent };
  if (!LIVE.has(status)) return { state: "unavailable", agent };
  return { state: "live", agent };
}
