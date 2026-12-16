// Pure helpers over `claude agents --json` rows and cw tickets. No DOM, no state.

import { AGENT_STATE, isAgentEnded, isAttachable, stateOf } from "./claude-agent.js";

export { isAttachable, stateOf };

const { WORKING, BUSY, BLOCKED, NEEDS_INPUT, DONE } = AGENT_STATE;
// claude agents reports background sessions as working/blocked/done and
// interactive ones as busy/idle; fold both vocabularies into one.
export const dotClass = (a) => {
  const s = stateOf(a);
  if (s === WORKING || s === BUSY) return "working";
  if (s === DONE) return "done";
  if (s === BLOCKED || s === NEEDS_INPUT) return "blocked";
  return "";
};
export const agentStatus = (a) => {
  const state = stateOf(a);
  return state === WORKING || state === BUSY ? "reported busy" : state.replace(/_/g, " ");
};
// A client's lamp in words (the lamp is a colour; this is its text alternative).
export const lampLabel = (level, laneCap = false) =>
  level === "blocked" ? (laneCap ? "lane cap reached" : "blocked") : level === "needs_you" ? "needs you" : "fine";
export const rank = (a) => ({ [WORKING]: 0, [BUSY]: 0, [BLOCKED]: 1, [NEEDS_INPUT]: 1 })[stateOf(a)] ?? 2;
export const keyOf = (a) => a.id ?? a.sessionId ?? `${a.pid}`;
export const shortCwd = (cwd) => (cwd ?? "(unknown)").replace(/^\/home\/[^/]+\//, "~/");
const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${Math.round(m % 60)}m` : `${Math.round(m)}m`);

// How a ticket looks when no live agent is linked: from cw's own status.
const TICKET_DOT = { running: "working", blocked_on_user: "blocked", awaiting_operator_signoff: "blocked" };

export function ticketView(t, agentById) {
  const agent = t.surface ? agentById.get(t.surface) : null;
  const stripe =
    t.recommend === "STOP"
      ? "bad"
      : t.recommend === "PEEK" || TICKET_DOT[t.status] === "blocked"
        ? "warn"
        : (agent ? dotClass(agent) : (TICKET_DOT[t.status] ?? "")) || "idle";
  const meta = [
    t.lane ? `lane ${t.lane}` : null,
    t.attempts ? `try ${t.attempts}` : null,
    t.prState && t.prState !== "UNKNOWN" ? `PR ${t.prState.toLowerCase()}` : null,
    t.live && t.idleMin >= 1 ? `idle ${fmtMin(t.idleMin)}` : null,
    // cw says running but the daemon says the session ended: a wedge candidate.
    t.live && agent && isAgentEnded(stateOf(agent)) ? `daemon: ${stateOf(agent)}` : null,
    t.status === "pending" ? "queued" : t.status === "blocked_on_user" ? "needs you" : null,
  ].filter(Boolean);
  return {
    agent,
    dot: agent ? dotClass(agent) : (TICKET_DOT[t.status] ?? ""),
    stripe,
    title: `#${t.ticketId}${t.stage ? ` · ${t.stage}` : ""}`,
    meta: meta.join(" · "),
    badge:
      t.recommend === "STOP"
        ? ["STOP", "bad"]
        : t.recommend === "PEEK"
          ? ["PEEK", "warn"]
          : [t.live ? "live" : t.status.replace(/_/g, " "), ""],
    reason: t.recommend !== "WAIT" ? t.reason : "",
  };
}
