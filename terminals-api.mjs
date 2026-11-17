// The cockpit terminals' API: the launchers, launching, the terminal list (with the ended terminals
// that can be resumed), killing one, and resuming one that ended with its tmux server (a reboot).
// Resuming starts the terminal again under the same tmux name, so the saved layout still points at
// it (resume-plan.mjs decides the command and directory). The records (session-records.mjs) are
// kept on the server's own clock, so a terminal is resumable whether or not a page was open.

import { realpath } from "node:fs/promises";
import { readClaudeSessions } from "./claude-sessions.mjs";
import { commandAvailable, loadConfig, RequestError, resolveInRoot, SESSION_RE } from "./launcher.mjs";
import { launcherSummaries } from "./launcher-summaries.mjs";
import { planResume } from "./resume-plan.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {import("./launcher.mjs").Launcher} Launcher */
/** @typedef {{ name: string, purpose: string, launcher: string, label: string, dir: string, exited: boolean, created: number | null }} TmuxSession */
/**
 * @typedef {object} Tmux
 * @property {() => Promise<TmuxSession[]>} list
 * @property {(target: { cwd: string, launcher: Launcher, values?: unknown, name?: string, label?: string }) => Promise<{ name: string, label: string }>} launch
 * @property {(name: string) => Promise<void>} kill
 */
/** @typedef {ReturnType<typeof import("./session-records.mjs").createSessionRecords>} Records */

// The tmux client's last words when its server goes (killed, or a shutdown's SIGTERM / SIGKILL), as
// opposed to "[exited]" when the session itself ended. Checked against tmux 3.3 and 3.4.
const SERVER_EXITED = /\[server exited/;
const SESSION_EXITED = /\[exited\]/;
const RECORD_EVERY_MS = 10_000;

/**
 * @param {object} deps
 * @param {string} deps.configPath
 * @param {Tmux} deps.tmux
 * @param {Records} deps.records
 * @param {string | null} deps.claudeSessions  Claude Code's session-file directory (null: none)
 * @param {boolean} deps.shellAccess
 * @param {(req: IncomingMessage) => Promise<Record<string, unknown>>} deps.readJson
 * @param {(req: IncomingMessage) => void} deps.requireSameOriginJsonPost
 * @param {() => void} deps.requireShellAccess
 * @param {(res: ServerResponse, status: number, body: unknown) => void} deps.sendJson
 */
export function createTerminalsApi({
  configPath,
  tmux,
  records,
  claudeSessions,
  shellAccess,
  readJson,
  requireSameOriginJsonPost,
  requireShellAccess,
  sendJson,
}) {
  const log = (/** @type {unknown} */ err) => console.error(`cw-cockpit: session records: ${err}`);
  /** @type {Map<string, Promise<unknown>>} */
  const resuming = new Map();

  /** Records the live terminals and the conversation in each. Never throws. */
  async function record() {
    try {
      const live = await tmux.list();
      const created = new Map(live.map((t) => [t.name, t.created]));
      const claude = claudeSessions ? await readClaudeSessions(created, { dir: claudeSessions }) : new Map();
      await records.observe(live, claude);
    } catch (err) {
      log(err);
    }
  }

  /** Keeps the records current on the server's own clock. @returns {() => void} stop */
  function startRecording(everyMs = RECORD_EVERY_MS) {
    if (!shellAccess) return () => {};
    void record();
    const timer = setInterval(() => void record(), everyMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  /** @param {IncomingMessage} _req @param {ServerResponse} res */
  async function list(_req, res) {
    if (!shellAccess) return sendJson(res, 200, { terminals: [], ended: [] });
    const terminals = await tmux.list();
    const ended = await records.ended(new Set(terminals.map((t) => t.name))).catch((err) => {
      log(err);
      return [];
    });
    sendJson(res, 200, { terminals, ended });
  }

  /** The configured launchers, with whether each is installed here. @param {IncomingMessage} _req @param {ServerResponse} res */
  async function launchers(_req, res) {
    const cfg = await loadConfig(configPath);
    sendJson(res, 200, {
      root: cfg.root,
      // tmux records each session's directory as a realpath, so a UI that turns a session's
      // directory back into a root-relative path needs to match this form as well.
      rootReal: await realpath(cfg.root).catch(() => cfg.root),
      default: cfg.default,
      launchers: await launcherSummaries(cfg.launchers),
      warnings: cfg.warnings,
      shellAccess,
      source: cfg.source,
    });
  }

  /** Starts a configured launcher in a workspace directory. @param {IncomingMessage} req @param {ServerResponse} res */
  async function launch(req, res) {
    requireSameOriginJsonPost(req);
    requireShellAccess();
    const body = await readJson(req);
    const cfg = await loadConfig(configPath);
    const launcher = cfg.launchers.find((l) => l.id === body.launcher);
    if (!launcher) throw new RequestError(`unknown launcher ${JSON.stringify(body.launcher)}`);
    if (!(await commandAvailable(launcher.command)))
      throw new RequestError(`${launcher.command?.[0] ?? launcher.label} was not found on PATH`);
    const { abs } = await resolveInRoot(cfg.root, body.path ?? "");
    sendJson(res, 200, await tmux.launch({ cwd: abs, launcher, values: body.values }));
    void record(); // recorded at once, not at the next tick
  }

  /** @param {IncomingMessage} req @param {ServerResponse} res */
  async function kill(req, res) {
    requireSameOriginJsonPost(req);
    requireShellAccess();
    const body = await readJson(req);
    const name = typeof body.name === "string" ? body.name : "";
    await tmux.kill(name);
    // Closed on purpose: not one to offer back after a reboot.
    await records.forget(name).catch(log);
    sendJson(res, 200, { ok: true });
  }

  /**
   * Follows a page's attach to tmux session `name` (the tmux client's output). The returned function,
   * called when the attach has ended, tells whether the tmux server went (the pane stays, to be
   * resumed); a session that ended by itself (an `exit`: closed on purpose) is forgotten.
   * @param {import("node:stream").Readable} output
   * @param {string} name
   * @returns {() => Promise<boolean>} serverGone
   */
  function watchAttach(output, name) {
    let tail = "";
    output.on("data", (chunk) => {
      tail = (tail + chunk).slice(-300);
    });
    return async () => {
      if (SERVER_EXITED.test(tail)) return true;
      if (SESSION_EXITED.test(tail)) await records.forget(name).catch(log);
      return false;
    };
  }

  /** @param {string} name */
  async function resumeOnce(name) {
    const saved = await records.get(name);
    if (!saved) throw new RequestError("nothing was recorded for this terminal, so it cannot be resumed", 404);
    const live = (await tmux.list()).find((t) => t.name === name);
    if (live) return { name, label: live.label, resumed: false };
    const { cwd, launcher } = await planResume(saved, await loadConfig(configPath));
    if (!(await commandAvailable(launcher.command, { cwd })))
      throw new RequestError(`${launcher.command?.[0] ?? launcher.label} was not found on PATH`);
    const started = await tmux.launch({ cwd, launcher, name, label: saved.label });
    void record(); // the resumed terminal's conversation is recorded as soon as it starts
    return { ...started, resumed: true, conversation: saved.claude !== null };
  }

  /** @param {IncomingMessage} req @param {ServerResponse} res */
  async function resume(req, res) {
    requireSameOriginJsonPost(req);
    requireShellAccess();
    const body = await readJson(req);
    const name = typeof body.name === "string" ? body.name : "";
    if (!SESSION_RE.test(name)) throw new RequestError("bad session name");
    // Two windows pressing at once: the second waits for the first and finds the session running.
    const pending = resuming.get(name);
    if (pending) await pending.catch(() => {});
    const run = resumeOnce(name);
    resuming.set(name, run);
    try {
      sendJson(res, 200, await run);
    } finally {
      if (resuming.get(name) === run) resuming.delete(name);
    }
  }

  return { startRecording, record, launchers, list, launch, kill, watchAttach, resume };
}
