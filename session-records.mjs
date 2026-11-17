// What ran in each cockpit terminal, kept on disk so a terminal lost with its tmux server (a reboot
// kills it) can be started again: its directory, label, launcher, and the Claude Code conversation
// last seen in it (claude-sessions.mjs).
//
// The file is the only copy of that mapping (Claude Code deletes its own file when it exits), so:
//  - every change is a read-modify-write of the current file under a lock file, so two cockpit
//    servers (the desktop app and a LAN server) never undo each other's records;
//  - reads never change the file; a file that cannot be parsed is moved aside (`.corrupt-<time>`)
//    by the next write, under the lock, never overwritten; a file that cannot be read, or that a
//    newer cockpit wrote, is left alone (nothing is written while it is there);
//  - age is counted from the last time any cockpit was alive, not from the wall clock, so a machine
//    that was off for a month keeps its records;
//  - a terminal forgotten on purpose leaves a tombstone, so a write already in flight cannot bring
//    it back.

import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { CLAUDE_SESSION_RE } from "./claude-sessions.mjs";
import { errCode } from "./errors.mjs";
import { SESSION_RE } from "./launcher.mjs";
import { isServerTerminal } from "./public/lib/kinds.js";
import { isObject } from "./public/lib/values.js";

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
// A lock whose holder's pid cannot be read (a crash mid-create) counts as abandoned after this long.
const LOCK_UNREADABLE_MS = 10_000;
// A lock is held for milliseconds. One older than this is abandoned whatever its pid says: the file
// survives a reboot, and the pid of a holder that died then may belong to another process now.
const LOCK_MAX_HOLD_MS = 60_000;

/** @typedef {import("./claude-sessions.mjs").ClaudeLink} ClaudeLink */
/**
 * @typedef {object} SessionRecord
 * @property {string} dir  where the terminal was first launched (kept across resumes)
 * @property {string} label
 * @property {string} launcher  the launcher id
 * @property {ClaudeLink | null} claude  the conversation last seen running in it
 * @property {number} claudeSeen  when that conversation was last seen, or the terminal came back (ms)
 * @property {number} seen  when the terminal was last seen alive (ms)
 */
/** @typedef {{ name: string, dir: string, label: string, claude: boolean }} EndedTerminal */
/** @typedef {{ sessions: Map<string, SessionRecord>, forgotten: Map<string, number> }} Store */
/** @typedef {{ name: string, purpose: string, dir: string, label: string, launcher: string, exited: boolean, created?: number | null }} LiveSession */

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

/** @param {number} pid */
function pidDead(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return errCode(err) === "ESRCH";
  }
}

/**
 * The records file. `file: null` keeps nothing (a server on a test's tmux socket that was given no
 * file of its own): `enabled` is false, reads are empty, writes are dropped.
 * @param {{ file: string | null, now?: () => number, log?: (message: string) => void, lockWaitMs?: number }} opts
 */
export function createSessionRecords({
  file,
  now = Date.now,
  log = (m) => console.error(`cw-cockpit: ${m}`),
  lockWaitMs = 3000,
}) {
  let queue = Promise.resolve();

  /**
   * The current file, never changing it. `corrupt`: it exists but cannot be parsed (it reads as
   * empty). Throws when it cannot be trusted: unreadable, or written by another cockpit version.
   * @returns {Promise<{ store: Store, corrupt: boolean }>}
   */
  async function read() {
    /** @type {Store} */
    const store = { sessions: new Map(), forgotten: new Map() };
    if (!file) return { store, corrupt: false };
    /** @type {string} */
    let text;
    try {
      text = await readFile(file, "utf8");
    } catch (err) {
      if (errCode(err) === "ENOENT") return { store, corrupt: false };
      throw err;
    }
    /** @type {unknown} */
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      return { store, corrupt: true };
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
    return { store, corrupt: false };
  }

  /**
   * Creates `path` exclusively holding `content`. False when it already exists. A failed write
   * leaves no file behind (an empty lock would block every writer).
   * @param {string} path @param {string} content
   */
  async function createExclusive(path, content) {
    /** @type {import("node:fs/promises").FileHandle} */
    let handle;
    try {
      handle = await open(path, "wx", 0o600);
    } catch (err) {
      if (errCode(err) === "EEXIST") return false;
      throw err;
    }
    try {
      await handle.writeFile(content);
    } catch (err) {
      await handle.close();
      await rm(path, { force: true });
      throw err;
    } finally {
      await handle.close().catch(() => {});
    }
    return true;
  }

  /** Whether the lock (or takeover) file at `path` was left by a process that is gone. @param {string} path */
  async function abandoned(path) {
    const held = await readFile(path, "utf8").catch(() => null);
    if (held === null) return { gone: false, held };
    const age = await stat(path).then(
      (s) => Date.now() - s.mtimeMs,
      () => 0,
    );
    if (age > LOCK_MAX_HOLD_MS) return { gone: true, held };
    const pid = Number(held.split(" ")[0]);
    if (Number.isInteger(pid) && pid > 0) return { gone: pidDead(pid), held };
    return { gone: age > LOCK_UNREADABLE_MS, held };
  }

  /**
   * Takes the lock file: created exclusively, holding this process's pid and a token. A lock whose
   * holder is dead is removed by one waiter at a time (under a `.takeover` file of its own), and only
   * if it still holds what that waiter judged dead, so a live lock is never broken.
   * @param {string} path
   * @returns {Promise<() => Promise<void>>} unlock: removes the lock only while it is still ours
   */
  async function lock(path) {
    const token = `${process.pid} ${randomBytes(8).toString("hex")}`;
    const takeover = `${path}.takeover`;
    const deadline = Date.now() + lockWaitMs;
    for (;;) {
      if (await createExclusive(path, token)) {
        return async () => {
          if ((await readFile(path, "utf8").catch(() => "")) === token) await rm(path, { force: true });
        };
      }
      const judged = await abandoned(path);
      if (judged.gone && (await createExclusive(takeover, token))) {
        try {
          if ((await readFile(path, "utf8").catch(() => null)) === judged.held) await rm(path, { force: true });
        } finally {
          await rm(takeover, { force: true });
        }
        continue;
      }
      if (judged.gone && (await abandoned(takeover)).gone) await rm(takeover, { force: true });
      else if (Date.now() > deadline) throw new Error(`${path} is held by another cockpit`);
      else await new Promise((resolve) => setTimeout(resolve, 25));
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
      const unlock = await lock(`${file}.lock`);
      try {
        const { store, corrupt } = await read();
        if (corrupt) {
          const aside = `${file}.corrupt-${now()}`;
          await rename(file, aside);
          log(`session records could not be parsed; moved to ${aside} and started afresh`);
        }
        if (!change(store) && !corrupt) return;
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
   * @param {{ links: Map<string, ClaudeLink>, trusted: boolean }} claude  from readClaudeSessions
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
        const link = claude.links.get(session.name) ?? null;
        // Started again (resumed) since it was last seen: its conversation gets a fresh grace, as
        // Claude has not written its session file yet.
        const revived = prior !== undefined && (session.created ?? 0) > prior.seen;
        const keep =
          prior?.claude && (revived || !claude.trusted || at - prior.claudeSeen < CLAUDE_GRACE_MS)
            ? prior.claude
            : null;
        /** @type {SessionRecord} */
        const next = {
          dir: prior?.dir ?? session.dir,
          label: session.label,
          launcher: session.launcher,
          claude: link ?? keep,
          claudeSeen: link || revived ? at : (prior?.claudeSeen ?? at),
          seen: at,
        };
        // Unchanged records are written only when their times are due, not on every pass. A live
        // conversation's time is kept within half the grace, so a shutdown never outlasts it.
        const due =
          !prior ||
          revived ||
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

  /** The terminal ended on purpose: drop it, and keep a tombstone for an hour. @param {string} name */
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
    return (await read()).store.sessions.get(name) ?? null;
  }

  /** Recorded terminals that are not running now. @param {Set<string>} liveNames @returns {Promise<EndedTerminal[]>} */
  async function ended(liveNames) {
    await queue;
    const { store } = await read();
    return [...store.sessions]
      .filter(([name]) => !liveNames.has(name) && !store.forgotten.has(name))
      .map(([name, r]) => ({ name, dir: r.dir, label: r.label, claude: r.claude !== null }));
  }

  return { enabled: file !== null, file, observe, forget, get, ended };
}
