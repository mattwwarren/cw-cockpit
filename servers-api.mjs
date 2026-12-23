// The Servers drawer's API: list the configured server commands, start one, and relaunch one that
// exited. A server command that is already running is never started twice: `cw dev-queue serve`
// and the like hold a lock, so a second copy dies at once and leaves a dead session behind.
// Starting a running server answers with the running session instead, and the page attaches to it.

import { commandAvailable, RequestError, resolveInRoot, SESSION_RE } from "./launcher.mjs";
import { PURPOSE_SERVER } from "./public/lib/kinds.js";
import { loadServerConfig } from "./server-config.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {{ id: string, label: string, command: string[] | null, env?: Record<string, string>, path: string }} ServerLauncher */
/** @typedef {{ name: string, purpose: string, launcher: string, label: string, dir: string, exited: boolean }} TmuxSession */
/**
 * @typedef {object} Tmux
 * @property {() => Promise<TmuxSession[]>} list
 * @property {(target: { cwd: string, launcher: ServerLauncher, purpose: typeof PURPOSE_SERVER }) => Promise<{ name: string, label: string }>} launch
 * @property {(target: { name: string, cwd: string, launcher: ServerLauncher }) => Promise<void>} relaunchServer
 */

/**
 * The first live (not exited) session, in tmux's listing order, running server command `id` in
 * `dir`, or null.
 * @param {TmuxSession[]} sessions
 * @param {string} id
 * @param {string} dir
 */
export function runningServer(sessions, id, dir) {
  return sessions.find((s) => s.purpose === PURPOSE_SERVER && !s.exited && s.launcher === id && s.dir === dir) ?? null;
}

/** @param {ServerLauncher} preset @param {string} abs */
async function requireAvailable(preset, abs) {
  if (!(await commandAvailable(preset.command, { cwd: abs })))
    throw new RequestError(`${preset.command?.[0] ?? preset.label} was not found on PATH or in the project directory`);
}

/**
 * @param {object} deps
 * @param {string} deps.configPath
 * @param {Tmux} deps.tmux
 * @param {(req: IncomingMessage) => boolean} deps.shellAccess  whether this request may use terminals
 * @param {(req: IncomingMessage) => Promise<Record<string, unknown>>} deps.readJson
 * @param {(req: IncomingMessage) => void} deps.requireSameOriginJsonPost
 * @param {(req: IncomingMessage) => void} deps.requireShellAccess
 * @param {(res: ServerResponse, status: number, body: unknown) => void} deps.sendJson
 */
export function createServersApi({
  configPath,
  tmux,
  shellAccess,
  readJson,
  requireSameOriginJsonPost,
  requireShellAccess,
  sendJson,
}) {
  // Starts in progress, by command and directory. The running check and the launch are separate
  // tmux calls, and a new session has no cockpit metadata until launch finishes, so two requests
  // (two windows, a double click, a relaunch of another dead copy) would otherwise both start a
  // copy. Starts and relaunches of one command in one directory therefore run one at a time, and
  // each checks for a running copy inside its turn.
  /** @type {Map<string, Promise<unknown>>} */
  const turns = new Map();
  /**
   * Runs `fn` after every earlier call for `key` has settled.
   * @template T @param {string} key @param {() => Promise<T>} fn @returns {Promise<T>}
   */
  function oneAtATime(key, fn) {
    const run = (turns.get(key) ?? Promise.resolve()).then(fn);
    const settled = run.catch(() => {});
    turns.set(key, settled);
    void settled.then(() => {
      if (turns.get(key) === settled) turns.delete(key);
    });
    return run;
  }
  /** @param {ServerLauncher} preset @param {string} abs */
  const commandKey = (preset, abs) => `${preset.id}\0${abs}`;

  /** @param {IncomingMessage} req @param {ServerResponse} res */
  async function list(req, res) {
    const cfg = await loadServerConfig(configPath);
    // Which commands are running is extra information: a tmux failure must not hide the list.
    const sessions = shellAccess(req) ? await tmux.list().catch(() => []) : [];
    const servers = await Promise.all(
      cfg.servers.map(async (s) => {
        const { abs } = await resolveInRoot(cfg.root, s.path);
        return {
          id: s.id,
          label: s.label,
          path: s.path,
          dir: abs,
          available: await commandAvailable(s.command, { cwd: abs }),
          running: runningServer(sessions, s.id, abs)?.name ?? null,
        };
      }),
    );
    sendJson(res, 200, { root: cfg.root, servers, warnings: cfg.warnings, shellAccess: shellAccess(req) });
  }

  /** @param {ServerLauncher} preset @param {string} abs */
  async function startOnce(preset, abs) {
    const running = runningServer(await tmux.list(), preset.id, abs);
    if (running) return { name: running.name, label: running.label, running: true };
    await requireAvailable(preset, abs);
    return { ...(await tmux.launch({ cwd: abs, launcher: preset, purpose: PURPOSE_SERVER })), running: false };
  }

  /** @param {IncomingMessage} req @param {ServerResponse} res */
  async function launch(req, res) {
    requireSameOriginJsonPost(req);
    requireShellAccess(req);
    const body = await readJson(req);
    const cfg = await loadServerConfig(configPath);
    const preset = cfg.servers.find((s) => s.id === body.server);
    if (!preset) throw new RequestError(`unknown server command ${JSON.stringify(body.server)}`);
    const { abs } = await resolveInRoot(cfg.root, preset.path);
    sendJson(res, 200, await oneAtATime(commandKey(preset, abs), () => startOnce(preset, abs)));
  }

  /** Respawns an exited server session in place. @param {IncomingMessage} req @param {ServerResponse} res */
  async function relaunch(req, res) {
    requireSameOriginJsonPost(req);
    requireShellAccess(req);
    const body = await readJson(req);
    const name = typeof body.name === "string" ? body.name : "";
    if (!SESSION_RE.test(name)) throw new RequestError("bad session name");
    const sessions = await tmux.list();
    const session = sessions.find((item) => item.name === name);
    if (!session) throw new RequestError("no such session", 404);
    if (session.purpose !== PURPOSE_SERVER) throw new RequestError("not a server session");
    const config = await loadServerConfig(configPath);
    const preset = config.servers.find((server) => server.id === session.launcher);
    if (!preset) throw new RequestError("server command is no longer configured", 404);
    const { abs } = await resolveInRoot(config.root, preset.path);
    await oneAtATime(commandKey(preset, abs), async () => {
      const other = runningServer(await tmux.list(), preset.id, abs);
      if (other && other.name !== name)
        throw new RequestError(
          `${preset.label} is already running in another session. Close this view and use that one.`,
          409,
        );
      await requireAvailable(preset, abs);
      await tmux.relaunchServer({ name, cwd: abs, launcher: preset });
    });
    sendJson(res, 200, { ok: true });
  }

  return { list, launch, relaunch };
}
