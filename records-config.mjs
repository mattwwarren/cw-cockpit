// Which session-records file and Claude Code session directory a cockpit server uses. The
// operator's own (under ~/.local/state and ~/.claude/sessions) belong to the operator's tmux socket
// only: a server on any other socket (every test) keeps nothing and reads nothing unless
// COCKPIT_SESSION_RECORDS and COCKPIT_CLAUDE_SESSIONS name its own.

import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CLAUDE_SESSIONS } from "./claude-sessions.mjs";
import { DEFAULT_TMUX_SOCKET } from "./launcher.mjs";
import { createSessionRecords } from "./session-records.mjs";

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {string} socket  the server's tmux socket
 */
export function recordsFor(env, socket) {
  const own = socket === DEFAULT_TMUX_SOCKET;
  const state = env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state");
  const file = env.COCKPIT_SESSION_RECORDS || (own ? join(state, "cw-cockpit", "sessions.json") : null);
  const claudeSessions = env.COCKPIT_CLAUDE_SESSIONS || (own ? DEFAULT_CLAUDE_SESSIONS : null);
  return { records: createSessionRecords({ file }), claudeSessions };
}
