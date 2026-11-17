// What ran in each cockpit terminal, kept on disk so a terminal lost with its tmux server (a reboot
// kills it) can be started again: its directory, label, launcher, and the Claude Code conversation
// last seen in it (claude-sessions.mjs).
//
// The file is the only copy of that mapping (Claude Code deletes its own file when it exits), so:
//  - every change is a read-modify-write of the current file under a lock file, so two cockpit
//    servers (the desktop app and a LAN server) never undo each other's records;
//  - a file that cannot be parsed is moved aside (`.corrupt-<time>`), never overwritten, and a file
//    that cannot be read, or that a newer cockpit wrote, is left alone (nothing is saved);
//  - age is counted from the last time any cockpit was alive, not from the wall clock, so a machine
//    that was off for a month keeps its records;
//  - a terminal closed on purpose leaves a tombstone, so a write already in flight cannot bring it
//    back.

import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CLAUDE_SESSION_RE, DEFAULT_CLAUDE_SESSIONS } from "./claude-sessions.mjs";
import { errCode } from "./errors.mjs";
import { SESSION_RE } from "./launcher.mjs";
import { isServerTerminal } from "./public/lib/kinds.js";
import { isObject } from "./public/lib/values.js";

export const DEFAULT_RECORDS_FILE = join(
  process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
  "cw-cockpit",
  "sessions.json",
);
const VERSION = 1;
const MAX_RECORDS = 200;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// A live record's `seen` is written at most this often (its other fields only when they change).
const SEEN_REFRESH_MS = 60 * 60 * 1000;
// A conversation is kept this long after its Claude process was last seen in the terminal: a
// shutdown ends Claude seconds before tmux, but someone who quit Claude and kept using the shell
// gets the shell back.
const CLAUDE_GRACE_MS = 5 * 60 * 1000;
const TOMBSTONE_MS = 60 * 60 * 1000;
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 3000;

/** @typedef {import("./claude-sessions.mjs").ClaudeLink} ClaudeLink */
/**
 * @typedef {object} SessionRecord
 * @property {string} dir  where the terminal was first launched (kept across resumes)
 * @property {string} label
 * @property {string} launcher  the launcher id
 * @property {ClaudeLink | null} claude  the conversation last seen running in it
 * @property {number} claudeSeen  when that conversation was last seen (ms)
 * @property {number} seen  when the terminal was last seen alive (ms)
 */
/** @typedef {{ name: string, dir: string, label: string, claude: boolean }} EndedTerminal */
/** @typedef {{ sessions: Map<string, SessionRecord>, forgotten: Map<string, number> }} Store */
/** @typedef {{ name: string, purpose: string, dir: string, label: string, launcher: string, exited: boolean }} LiveSession */

/** @param {unknown} raw @returns {SessionRecord | null} */
function cleanRecord(raw) {
  if (!isObject(raw)) return null;
  const { dir, label, launcher, claude, claudeSeen, seen } = raw;
  if (typeof dir !== "string" || typeof label !== "string" || typeof launcher !== "string") return null;
  if (typeof seen !== "number") return null;
  const link =
    isObject(claude) &&
    typeof claude.sessionId === "string" &&
    CLAUDE_SESSION_RE.test(claude.sessionId) &&
    typeof claude.cwd === "string"
      ? { sessionId: claude.sessionId, cwd: claude.cwd }
      : null;
  return { dir, label, launcher, claude: link, claudeSeen: typeof claudeSeen === "number" ? claudeSeen : seen, seen };
}

/** The fields a resume uses: a change in any of them is written at once. @param {SessionRecord} a @param {SessionRecord} b */
const sameRecord = (a, b) =>
  a.dir === b.dir &&
  a.label === b.label &&
  a.launcher === b.launcher &&
  a.claude?.sessionId === b.claude?.sessionId &&
  a.claude?.cwd === b.claude?.cwd;

/**
 * The records file. `file: null` keeps nothing (a test or a second tmux socket that was given no
 * file of its own): every read is empty and every write is dropped.
 * @param {{ file: string | null, now?: () => number, log?: (message: string) => void }} opts
 */
export function createSessionRecords({ file, now = Date.now, log = (m) => console.error(`cw-cockpit: ${m}`) }) {
  let queue = Promise.resolve();

  /** @returns {Promise<Store>} the current file; throws (and nothing may be written) when it cannot be trusted */
  async function read() {
    /** @type {Store} */
    const store = { sessions: new Map(), forgotten: new Map() };
    if (!file) return store;
    /** @type {string} */
    let text;
    try {
      text = await readFile(file, "utf8");
    } catch (err) {
      if (errCode(err) === "ENOENT") return store;
      throw err;
    }
    /** @type {unknown} */
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      const aside = `${file}.corrupt-${now()}`;
      await rename(file, aside);
      log(`session records could not be parsed; moved to ${aside} and started afresh`);
      return store;
    }
    if (!isObject(raw) || raw.v !== VERSION) throw new Error(`${file} was written by another cockpit version`);
    if (isObject(raw.sessions)) {
      for (const [name, value] of Object.entries(raw.sessions)) {
        const record = cleanRecord(value);
        if (record && SESSION_RE.test(name)) store.sessions.set(name, record);
      }
    }
    if (isObject(raw.forgotten)) {
      for (const [name, at] of Object.entries(raw.forgotten)) if (typeof at === "number") store.forgotten.set(name, at);
    }
    return store;
  }

  /** Takes the lock file (exclusive create), breaking one left by a process that died holding it. */
  async function lock() {
    const path = `${file}.lock`;
    const deadline = now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        await (await open(path, "wx", 0o600)).close();
        return () => rm(path, { force: true });
      } catch (err) {
        if (errCode(err) !== "EEXIST") throw err;
        const age = await stat(path).then(
          (s) => Date.now() - s.mtimeMs,
          () => 0,
        );
        if (age > LOCK_STALE_MS) await rm(path, { force: true });
        else if (now() > deadline) throw new Error(`${path} is held by another cockpit`);
        else await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
  }

  /**
   * Applies `change` to the current file and writes it back if `change` says something changed.
   * One at a time in this process, and under the lock file across processes.
   * @param {(store: Store) => boolean} change
   */
  function update(change) {
    const run = queue.then(async () => {
      if (!file) return;
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      const unlock = await lock();
      try {
        const store = await read();
        if (!change(store)) return;
        const text = `${JSON.stringify(
          { v: VERSION, sessions: Object.fromEntries(store.sessions), forgotten: Object.fromEntries(store.forgotten) },
          null,
          2,
        )}\n`;
        const tmp = `${file}.${process.pid}.tmp`;
        await writeFile(tmp, text, { mode: 0o600 });
        await rename(tmp, file);
      } finally {
        await unlock();
      }
    });
    queue = run.catch(() => {});
    return run;
  }

  /**
   * Records the live work terminals (not servers, not exited panes) and the conversation in each.
   * @param {LiveSession[]} live
   * @param {Map<string, ClaudeLink>} claude  from readClaudeSessions
   */
  function observe(live, claude) {
    return update((store) => {
      const at = now();
      // The newest `seen` before this pass: the last time a cockpit was alive. Age counts from it.
      const lastAlive = Math.max(0, ...[...store.sessions.values()].map((r) => r.seen));
      let changed = false;
      for (const [name, when] of store.forgotten) {
        if (at - when > TOMBSTONE_MS) {
          store.forgotten.delete(name);
          changed = true;
        }
      }
      for (const session of live) {
        if (isServerTerminal(session) || session.exited || !session.dir || store.forgotten.has(session.name)) continue;
        const prior = store.sessions.get(session.name);
        const link = claude.get(session.name) ?? null;
        const keep = prior?.claude && at - prior.claudeSeen < CLAUDE_GRACE_MS ? prior.claude : null;
        /** @type {SessionRecord} */
        const next = {
          dir: prior?.dir ?? session.dir,
          label: session.label,
          launcher: session.launcher,
          claude: link ?? keep,
          claudeSeen: link ? at : (prior?.claudeSeen ?? at),
          seen: at,
        };
        // Unchanged records are written only when their times are due, not on every pass. A live
        // conversation's time is kept within half the grace, so a shutdown never outlasts it.
        const due =
          !prior ||
          !sameRecord(prior, next) ||
          at - prior.seen > SEEN_REFRESH_MS ||
          (link !== null && at - prior.claudeSeen > CLAUDE_GRACE_MS / 2);
        if (due) {
          store.sessions.set(session.name, next);
          changed = true;
        }
      }
      const ranked = [...store.sessions].sort((a, b) => b[1].seen - a[1].seen);
      for (const [index, [name, record]] of ranked.entries()) {
        if (index >= MAX_RECORDS || lastAlive - record.seen > MAX_AGE_MS) {
          store.sessions.delete(name);
          changed = true;
        }
      }
      return changed;
    });
  }

  /** The operator ended the terminal on purpose: drop it, and keep a tombstone for an hour. @param {string} name */
  function forget(name) {
    return update((store) => {
      store.sessions.delete(name);
      store.forgotten.set(name, now());
      return true;
    });
  }

  /** @param {string} name @returns {Promise<SessionRecord | null>} */
  async function get(name) {
    await queue;
    return (await read()).sessions.get(name) ?? null;
  }

  /** Recorded terminals that are not running now. @param {Set<string>} liveNames @returns {Promise<EndedTerminal[]>} */
  async function ended(liveNames) {
    await queue;
    const store = await read();
    return [...store.sessions]
      .filter(([name]) => !liveNames.has(name) && !store.forgotten.has(name))
      .map(([name, r]) => ({ name, dir: r.dir, label: r.label, claude: r.claude !== null }));
  }

  return { observe, forget, get, ended };
}

/**
 * The records and the Claude Code session directory a server uses. The operator's own (under
 * ~/.local/state and ~/.claude/sessions) belong to the operator's tmux socket only: a server on any
 * other socket (every test) keeps nothing and reads nothing unless COCKPIT_SESSION_RECORDS and
 * COCKPIT_CLAUDE_SESSIONS name its own.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} socket  the cockpit's tmux socket
 * @param {string} defaultSocket
 */
export function recordsFor(env, socket, defaultSocket) {
  const own = socket === defaultSocket;
  const file = env.COCKPIT_SESSION_RECORDS || (own ? DEFAULT_RECORDS_FILE : null);
  const claudeSessions = env.COCKPIT_CLAUDE_SESSIONS || (own ? DEFAULT_CLAUDE_SESSIONS : null);
  return { records: createSessionRecords({ file }), claudeSessions };
}
