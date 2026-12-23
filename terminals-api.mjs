// The cockpit terminals' API: the launchers, launching, the terminal list (with the ended terminals
// that can be resumed), killing one, and resuming one that ended with its tmux server (a reboot).
// Resuming starts the terminal again under the same tmux name, so the saved layout still points at
// it (resume-plan.mjs decides the command and directory). The records (session-records.mjs) are
// kept on the server's own clock, so a terminal is resumable whether or not a page was open.

import { realpath } from "node:fs/promises";
import { readAppearance } from "./appearance.mjs";
import { readClaudeSessions } from "./claude-sessions.mjs";
import { readKeybindings, startupKeybindings } from "./keybindings-config.mjs";
import { commandAvailable, loadConfig, RequestError, resolveInRoot, SESSION_RE } from "./launcher.mjs";
import { launcherSummaries } from "./launcher-summaries.mjs";
import { readNotesDir } from "./notes.mjs";
import { keysById, mainBindingsById } from "./public/lib/keybindings.js";
import { planResume } from "./resume-plan.mjs";
import { readRuntimeSettings } from "./runtime-settings.mjs";
import { PANE_FORMAT, listProcesses as psProcesses, terminalActivity } from "./terminal-activity.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {import("./launcher.mjs").Launcher} Launcher */
/** @typedef {{ name: string, purpose: string, launcher: string, label: string, dir: string, exited: boolean, created: number | null }} TmuxSession */
/**
 * @typedef {object} Tmux
 * @property {() => Promise<TmuxSession[]>} list
 * @property {(target: { cwd: string, launcher: Launcher, values?: unknown, name?: string, label?: string }) => Promise<{ name: string, label: string }>} launch
 * @property {(name: string) => Promise<void>} kill
 * @property {(format: string) => Promise<string>} listPanes
 */
/** @typedef {ReturnType<typeof import("./session-records.mjs").createSessionRecords>} Records */

// The tmux client's last words when its server goes: "[server exited]" (killed, or a shutdown's
// SIGTERM) or "[server exited unexpectedly]" (SIGKILL), against "[exited]" when only the session
// ended (probed on tmux 3.3). Only the very end of the output counts: the screen can show the text.
const SERVER_EXITED = /\[server exited[^\]\r\n]*\]\s*$/;
const RECORD_EVERY_MS = 10_000;
const MAX_ACTIVITY_NAMES = 64;

/**
 * @param {object} deps
 * @param {string} deps.configPath
 * @param {Tmux} deps.tmux
 * @param {Records} deps.records
 * @param {string | null} deps.claudeSessions  Claude Code's session-file directory (null: none)
 * @param {(req: IncomingMessage) => boolean} deps.shellAccess  whether this request may use terminals
 * @param {(req: IncomingMessage) => boolean} deps.claudeAttach  whether this request's listener attaches to Claude sessions
 * @param {boolean} deps.recording  whether this process keeps the terminal records
 * @param {(req: IncomingMessage) => Promise<Record<string, unknown>>} deps.readJson
 * @param {(req: IncomingMessage) => void} deps.requireSameOriginJsonPost
 * @param {(req: IncomingMessage) => void} deps.requireShellAccess
 * @param {(res: ServerResponse, status: number, body: unknown) => void} deps.sendJson
 * @param {number} [deps.drainMs]  how long an ended attach's output may take to drain
 * @param {() => Promise<string>} [deps.listProcesses]  the process table (terminal-activity.mjs)
 */
export function createTerminalsApi({
  configPath,
  tmux,
  records,
  claudeSessions,
  shellAccess,
  claudeAttach,
  recording,
  readJson,
  requireSameOriginJsonPost,
  requireShellAccess,
  sendJson,
  drainMs = 1000,
  listProcesses = psProcesses,
}) {
  // Read now, not at the first request: these are the main-scope keys in effect until a restart.
  const startup = startupKeybindings(configPath);
  // The same trouble (an unreadable records file) is logged once until it clears, not every poll.
  let lastLogged = "";
  const log = (/** @type {unknown} */ err) => {
    const message = `cw-cockpit: session records: ${err}`;
    if (message !== lastLogged) console.error(message);
    lastLogged = message;
  };
  /** @type {Map<string, Promise<unknown>>} */
  const resuming = new Map();
  let lastPass = Promise.resolve();

  /**
   * Records the live terminals and the conversation in each. Passes run one at a time. A terminal
   * is never forgotten for being absent (a tmux that died, or a shutdown ending sessions one by one,
   * looks the same): only a kill from the cockpit forgets one, and an exited terminal's record ages
   * out. Never throws.
   */
  function record() {
    if (!records.enabled) return lastPass;
    lastPass = lastPass.then(async () => {
      try {
        const live = await tmux.list();
        const created = new Map(live.map((t) => [t.name, t.created ?? null]));
        const claude = claudeSessions
          ? await readClaudeSessions(created, { dir: claudeSessions })
          : { links: new Map(), trusted: false };
        await records.observe(live, claude);
        lastLogged = "";
      } catch (err) {
        log(err);
      }
    });
    return lastPass;
  }

  /** Keeps the records current on the server's own clock. @returns {() => void} stop */
  function startRecording(everyMs = RECORD_EVERY_MS) {
    if (!recording || !records.enabled) return () => {};
    void record();
    const timer = setInterval(() => void record(), everyMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  /** @param {IncomingMessage} req @param {ServerResponse} res */
  async function list(req, res) {
    if (!shellAccess(req)) return sendJson(res, 200, { terminals: [], ended: [] });
    const terminals = await tmux.list();
    const ended = await records.ended(new Set(terminals.map((t) => t.name))).catch((err) => {
      log(err);
      return [];
    });
    sendJson(res, 200, { terminals, ended });
  }

  /** The configured launchers, with whether each is installed here. @param {IncomingMessage} req @param {ServerResponse} res */
  async function launchers(req, res) {
    const cfg = await loadConfig(configPath);
    const { appearance, problems: appearanceWarnings } = await readAppearance(configPath);
    const { shortcuts, problems: keybindingWarnings } = await readKeybindings(configPath);
    sendJson(res, 200, {
      root: cfg.root,
      // tmux records each session's directory as a realpath, so a UI that turns a session's
      // directory back into a root-relative path needs to match this form as well.
      rootReal: await realpath(cfg.root).catch(() => cfg.root),
      default: cfg.default,
      launchers: await launcherSummaries(cfg.launchers),
      warnings: [...cfg.warnings, ...appearanceWarnings, ...keybindingWarnings],
      shellAccess: shellAccess(req),
      claudeAttach: claudeAttach(req),
      source: cfg.source,
      appearance,
      effectiveBindings: keysById(shortcuts),
      mainBindings: mainBindingsById((await startup).shortcuts),
      keepAwake: (await readRuntimeSettings(configPath))["power.keepAwake"]?.value,
      notesDir: await readNotesDir(configPath, cfg.root).catch(() => ""),
    });
  }

  /** Starts a configured launcher in a workspace directory. @param {IncomingMessage} req @param {ServerResponse} res */
  async function launch(req, res) {
    requireSameOriginJsonPost(req);
    requireShellAccess(req);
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
    requireShellAccess(req);
    const body = await readJson(req);
    const name = typeof body.name === "string" ? body.name : "";
    await tmux.kill(name);
    // Closed on purpose: not one to offer back after a reboot.
    await records.forget(name).catch(log);
    sendJson(res, 200, { ok: true });
  }

  /** What is still running in the named terminals, asked before a tab closes. @param {IncomingMessage} req @param {ServerResponse} res */
  async function activity(req, res) {
    requireSameOriginJsonPost(req);
    requireShellAccess(req);
    const { names } = await readJson(req);
    if (!Array.isArray(names) || names.length > MAX_ACTIVITY_NAMES) throw new RequestError("bad session names");
    if (!names.every((name) => typeof name === "string" && SESSION_RE.test(name)))
      throw new RequestError("bad session name");
    const listPanes = () => tmux.listPanes(PANE_FORMAT);
    sendJson(res, 200, { running: await terminalActivity(names, { listPanes, listProcesses }) });
  }

  /**
   * Follows a page's attach to tmux session `name` (the tmux client's output). The returned function,
   * called when the attach process has exited on its own (not when the page left: pty-attach.mjs does
   * not ask then), tells whether the tmux server went, so the pane stays to be resumed: the client's
   * last words say so, and tmux confirms the session is gone.
   * @param {import("node:stream").Readable} output
   * @param {string} name
   * @returns {() => Promise<boolean>} serverGone
   */
  function watchAttach(output, name) {
    let tail = "";
    output.on("data", (chunk) => {
      tail = (tail + chunk).slice(-300);
    });
    // A process's `exit` can come before its last output is read: wait for the output to end too
    // (bounded; `close` on the process would wait for the control pipe the server holds open).
    const drained = new Promise((resolve) => {
      output.once("end", resolve);
      output.once("close", resolve);
    });
    return async () => {
      /** @type {(value?: unknown) => void} */
      let timedOut = () => {};
      const timeout = new Promise((resolve) => {
        timedOut = resolve;
      });
      const timer = setTimeout(() => timedOut(), drainMs);
      timer.unref();
      await Promise.race([drained, timeout]);
      clearTimeout(timer);
      if (!SERVER_EXITED.test(tail)) return false;
      const live = await tmux.list().catch(() => null);
      return live !== null && !live.some((t) => t.name === name);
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
    requireShellAccess(req);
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

  // The POST routes under /api/terminals/, by path.
  const actions = new Map([
    ["/api/terminals/resume", resume],
    ["/api/terminals/kill", kill],
    ["/api/terminals/activity", activity],
  ]);
  /** @param {IncomingMessage} _req @param {ServerResponse} res */
  const notFound = async (_req, res) => sendJson(res, 404, { error: "not found" });
  /** The handler for a path under /api/terminals/ (a 404 for an unknown one). @param {string} path */
  const action = (path) => actions.get(path) ?? notFound;
  return { startRecording, record, launchers, list, launch, action, watchAttach };
}
