// Reads which Claude Code conversation runs in which cockpit terminal.
//
// Claude Code writes one file per running process to ~/.claude/sessions/<pid>.json with its
// `sessionId`, its `cwd` and, inside tmux, `"tmux": "<session>:@window.%pane"`
// (test/fixtures/claude_session_file*.json are redacted captures). It removes the file when the
// process exits; one left behind by a crash or a reboot is stale, and its pid may since belong to
// another process. A file counts only while its pid is alive and it was started after the tmux
// session it names was created.

import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { errCode } from "./errors.mjs";
import { SESSION_RE } from "./launcher.mjs";
import { isObject } from "./public/lib/values.js";

export const CLAUDE_SESSION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const DEFAULT_CLAUDE_SESSIONS = join(homedir(), ".claude", "sessions");
// tmux `created` has one-second resolution; a conversation started in the session's first second
// must still count.
const CREATED_SLACK_MS = 2000;

/** @typedef {{ sessionId: string, cwd: string }} ClaudeLink */

/** @param {number} pid */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return errCode(err) === "EPERM";
  }
}

/**
 * The live Claude Code conversation in each cockpit tmux session. `trusted` is true only when the
 * read found at least one: positive evidence that it still works here (a Claude Code format change,
 * a moved directory or another pid namespace would all read as "no conversations"). Without it a
 * caller keeps the conversations it knew rather than drop them.
 * @param {Map<string, number | null>} sessions  live cockpit session name -> its tmux `created` (ms)
 * @param {{ dir?: string, isAlive?: (pid: number) => boolean }} [opts]
 * @returns {Promise<{ links: Map<string, ClaudeLink>, trusted: boolean }>}
 */
export async function readClaudeSessions(sessions, { dir = DEFAULT_CLAUDE_SESSIONS, isAlive = pidAlive } = {}) {
  /** @type {Map<string, ClaudeLink & { startedAt: number }>} */
  const found = new Map();
  const result = (/** @type {boolean} */ trusted) => ({
    links: new Map([...found].map(([name, { sessionId, cwd }]) => [name, { sessionId, cwd }])),
    trusted,
  });
  if (sessions.size === 0) return result(false);
  /** @type {string[]} */
  let files;
  try {
    files = await readdir(dir);
  } catch {
    return result(false);
  }
  for (const file of files) {
    if (!/^\d+\.json$/.test(file)) continue;
    /** @type {unknown} */
    let data;
    try {
      data = JSON.parse(await readFile(join(dir, file), "utf8"));
    } catch {
      continue; // being written, or not ours to understand
    }
    if (!isObject(data)) continue;
    const { pid, sessionId, cwd, tmux, startedAt } = data;
    if (typeof pid !== "number" || typeof sessionId !== "string" || !CLAUDE_SESSION_RE.test(sessionId)) continue;
    if (typeof cwd !== "string" || !cwd.startsWith("/") || typeof tmux !== "string") continue;
    const name = tmux.split(":")[0] ?? "";
    if (!SESSION_RE.test(name) || !sessions.has(name)) continue;
    const started = typeof startedAt === "number" ? startedAt : 0;
    const created = sessions.get(name);
    if (created && started < created - CREATED_SLACK_MS) continue; // from an earlier session of that name
    if (!isAlive(pid)) continue;
    // Two live Claude processes in one tmux session (a subshell): the newest is the one on screen.
    const prior = found.get(name);
    if (!prior || prior.startedAt < started) found.set(name, { sessionId, cwd, startedAt: started });
  }
  return result(found.size > 0);
}
