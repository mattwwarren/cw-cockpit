// What ran in each cockpit terminal, kept on disk so a terminal lost with its tmux server (a reboot
// kills it) can be started again: the same launcher in the same directory, and for Claude Code the
// same conversation (`claude --resume <id>`).
//
// Claude Code writes one file per running process to ~/.claude/sessions/<pid>.json with its
// `sessionId`, its `cwd` and, inside tmux, `"tmux": "<session>:@window.%pane"`. It removes the file
// when the process exits, so the live mapping disappears exactly when it is needed: this module
// copies it into the record while the session is alive. Files whose pid is dead (a crash, a reboot)
// are ignored.

import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { errCode } from "./errors.mjs";
import { isObject } from "./public/lib/values.js";

export const CLAUDE_SESSION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION_NAME_RE = /^cockpit-[a-z0-9-]{1,40}$/;
const MAX_RECORDS = 200;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** @typedef {{ sessionId: string, cwd: string }} ClaudeLink */
/**
 * @typedef {object} SessionRecord
 * @property {string} dir  the directory the terminal was launched in
 * @property {string} label  its tab label
 * @property {string} launcher  the launcher id
 * @property {ClaudeLink | null} claude  the Claude Code conversation last seen running in it
 * @property {number} seen  when the session was last seen alive (ms)
 */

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
 * Live Claude Code processes that run inside a cockpit tmux session, keyed by session name.
 * @param {string} [dir]
 * @param {(pid: number) => boolean} [isAlive]
 * @returns {Promise<Map<string, ClaudeLink & { startedAt: number }>>}
 */
export async function readClaudeSessions(dir = join(homedir(), ".claude", "sessions"), isAlive = pidAlive) {
  /** @type {Map<string, ClaudeLink & { startedAt: number }>} */
  const found = new Map();
  /** @type {string[]} */
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return found;
  }
  for (const file of names) {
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
    if (!SESSION_NAME_RE.test(name) || !isAlive(pid)) continue;
    const started = typeof startedAt === "number" ? startedAt : 0;
    // Two live Claude processes in one tmux session (a subshell): the newest is the one on screen.
    const prior = found.get(name);
    if (!prior || prior.startedAt < started) found.set(name, { sessionId, cwd, startedAt: started });
  }
  return found;
}

/** @param {unknown} raw @returns {SessionRecord | null} */
function cleanRecord(raw) {
  if (!isObject(raw)) return null;
  const { dir, label, launcher, claude, seen } = raw;
  if (typeof dir !== "string" || typeof label !== "string" || typeof launcher !== "string") return null;
  if (typeof seen !== "number") return null;
  const link =
    isObject(claude) &&
    typeof claude.sessionId === "string" &&
    CLAUDE_SESSION_RE.test(claude.sessionId) &&
    typeof claude.cwd === "string"
      ? { sessionId: claude.sessionId, cwd: claude.cwd }
      : null;
  return { dir, label, launcher, claude: link, seen };
}

/**
 * @param {{ file?: string, now?: () => number, readClaude?: () => ReturnType<typeof readClaudeSessions> }} [opts]
 */
export function createSessionRecords({
  file = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "cw-cockpit", "sessions.json"),
  now = Date.now,
  readClaude = () => readClaudeSessions(),
} = {}) {
  // An explicit `file: undefined` (an unset environment variable) means the default above.
  /** @type {Map<string, SessionRecord> | null} */
  let records = null;
  let writing = Promise.resolve();

  async function load() {
    if (records) return records;
    /** @type {Map<string, SessionRecord>} */
    const loaded = new Map();
    try {
      const raw = JSON.parse(await readFile(file, "utf8"));
      if (isObject(raw) && isObject(raw.sessions)) {
        for (const [name, value] of Object.entries(raw.sessions)) {
          const record = cleanRecord(value);
          if (record && SESSION_NAME_RE.test(name)) loaded.set(name, record);
        }
      }
    } catch {
      // Missing or unreadable: start empty. The file is a convenience, never a reason to fail.
    }
    records ??= loaded;
    return records;
  }

  function save() {
    const current = records;
    if (!current) return writing;
    const text = `${JSON.stringify({ v: 1, sessions: Object.fromEntries(current) }, null, 2)}\n`;
    writing = writing.then(async () => {
      try {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        const tmp = `${file}.${process.pid}.tmp`;
        await writeFile(tmp, text, { mode: 0o600 });
        await rename(tmp, file);
      } catch (err) {
        console.error(`cw-cockpit: could not save session records to ${file}: ${err}`);
      }
    });
    return writing;
  }

  /**
   * Records every live terminal (not servers) and the Claude conversation running in it. Called
   * with each terminal listing; writes only when something a resume needs has changed.
   * @param {{ name: string, purpose: string, dir: string, label: string, launcher: string, exited: boolean }[]} live
   */
  async function observe(live) {
    const map = await load();
    const claude = await readClaude();
    const at = now();
    let changed = false;
    for (const session of live) {
      if (session.purpose !== "terminal" || session.exited || !session.dir) continue;
      const prior = map.get(session.name);
      const link = claude.get(session.name);
      const next = {
        dir: session.dir,
        label: session.label,
        launcher: session.launcher,
        claude: link ? { sessionId: link.sessionId, cwd: link.cwd } : (prior?.claude ?? null),
        seen: at,
      };
      if (
        !prior ||
        prior.dir !== next.dir ||
        prior.label !== next.label ||
        prior.launcher !== next.launcher ||
        prior.claude?.sessionId !== next.claude?.sessionId ||
        prior.claude?.cwd !== next.claude?.cwd ||
        at - prior.seen > 60 * 60 * 1000 // refresh `seen` hourly so live sessions are not pruned
      ) {
        changed = true;
      }
      map.set(session.name, next);
    }
    // Drop records nobody has seen for a month, and keep the newest MAX_RECORDS.
    const ranked = [...map].sort((a, b) => b[1].seen - a[1].seen);
    for (const [index, [name, record]] of ranked.entries()) {
      if (index >= MAX_RECORDS || at - record.seen > MAX_AGE_MS) {
        map.delete(name);
        changed = true;
      }
    }
    if (changed) await save();
  }

  /** @param {string} name */
  async function get(name) {
    return (await load()).get(name) ?? null;
  }

  /** The operator ended the session on purpose: it is not one to bring back. @param {string} name */
  async function forget(name) {
    if ((await load()).delete(name)) await save();
  }

  /** Records of sessions that are not running now, for the page to offer as resumable. @param {Set<string>} liveNames */
  async function ended(liveNames) {
    const map = await load();
    return [...map]
      .filter(([name]) => !liveNames.has(name))
      .map(([name, r]) => ({ name, dir: r.dir, label: r.label, claude: r.claude !== null }));
  }

  return { observe, get, forget, ended };
}

/**
 * The argv that brings a recorded terminal back. When a Claude Code conversation was running in it,
 * that conversation resumes: a `claude` launcher keeps its own flags, minus worktree flags (the
 * conversation already lives in its worktree, and `-w` would make a new one) and flags that pick a
 * different conversation, plus `--resume <id>`; a login-shell terminal (Claude started by hand)
 * runs `claude --resume <id>`, with the shell back when it exits. Any other launcher, or a terminal
 * with no conversation, starts again exactly as configured.
 * @param {string[] | null} command  the launcher's configured argv (null: a login shell)
 * @param {ClaudeLink | null} claude
 */
export function resumeArgv(command, claude) {
  if (claude === null) return command;
  if (command === null) return ["claude", "--resume", claude.sessionId];
  if (basename(command[0] ?? "") !== "claude") return command;
  const out = [];
  for (let i = 0; i < command.length; i++) {
    const arg = /** @type {string} */ (command[i]);
    const next = command[i + 1];
    const takesOptionalValue = arg === "-w" || arg === "--worktree" || arg === "-r" || arg === "--resume";
    if (i > 0 && takesOptionalValue) {
      if (next !== undefined && !next.startsWith("-")) i++;
      continue;
    }
    if (i > 0 && arg === "--session-id") {
      i++;
      continue;
    }
    if (i > 0 && (arg === "-c" || arg === "--continue" || /^--(worktree|resume|session-id)=/.test(arg))) continue;
    out.push(arg);
  }
  return [...out, "--resume", claude.sessionId];
}
