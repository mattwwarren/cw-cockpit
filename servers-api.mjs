// The Servers drawer's API: list the configured server commands, and start one. A server command
// that is already running is never started twice: `cw dev-queue serve` and the like hold a lock, so
// a second copy dies at once and leaves a dead session behind. Starting a running server answers
// with the running session instead, and the page attaches to it.

import { commandAvailable, RequestError, resolveInRoot } from "./launcher.mjs";
import { PURPOSE_SERVER } from "./public/lib/kinds.js";
import { loadServerConfig } from "./server-config.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {{ name: string, purpose: string, launcher: string, label: string, dir: string, exited: boolean }} TmuxSession */
/** @typedef {import("./launcher.mjs").Launcher} Launcher */
/**
 * @typedef {object} Tmux
 * @property {() => Promise<TmuxSession[]>} list
 * @property {(target: { cwd: string, launcher: Launcher, purpose: typeof PURPOSE_SERVER }) => Promise<{ name: string, label: string }>} launch
 */

/**
 * The live (not exited) session running server command `id` in `dir`, newest first, or null.
 * @param {TmuxSession[]} sessions
 * @param {string} id
 * @param {string} dir
 */
export function runningServer(sessions, id, dir) {
  return sessions.find((s) => s.purpose === PURPOSE_SERVER && !s.exited && s.launcher === id && s.dir === dir) ?? null;
}

/**
 * @param {object} deps
 * @param {string} deps.configPath
 * @param {Tmux} deps.tmux
 * @param {boolean} deps.shellAccess
 * @param {(req: IncomingMessage) => Promise<Record<string, unknown>>} deps.readJson
 * @param {(req: IncomingMessage) => void} deps.requireSameOriginJsonPost
 * @param {() => void} deps.requireShellAccess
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
  /** @param {IncomingMessage} _req @param {ServerResponse} res */
  async function list(_req, res) {
    const cfg = await loadServerConfig(configPath);
    // Which commands are running is extra information: a tmux failure must not hide the list.
    const sessions = shellAccess ? await tmux.list().catch(() => []) : [];
    const servers = await Promise.all(
      cfg.servers.map(async (s) => {
        const { abs } = await resolveInRoot(cfg.root, s.path);
        return {
          id: s.id,
          label: s.label,
          path: s.path,
          available: await commandAvailable(s.command, { cwd: abs }),
          running: runningServer(sessions, s.id, abs)?.name ?? null,
        };
      }),
    );
    sendJson(res, 200, { root: cfg.root, servers, warnings: cfg.warnings, shellAccess });
  }

  /** @param {IncomingMessage} req @param {ServerResponse} res */
  async function launch(req, res) {
    requireSameOriginJsonPost(req);
    requireShellAccess();
    const body = await readJson(req);
    const cfg = await loadServerConfig(configPath);
    const preset = cfg.servers.find((s) => s.id === body.server);
    if (!preset) throw new RequestError(`unknown server command ${JSON.stringify(body.server)}`);
    const { abs } = await resolveInRoot(cfg.root, preset.path);
    const running = runningServer(await tmux.list(), preset.id, abs);
    if (running) return sendJson(res, 200, { name: running.name, label: running.label, running: true });
    if (!(await commandAvailable(preset.command, { cwd: abs })))
      throw new RequestError(`${preset.command?.[0]} was not found on PATH or in the project directory`);
    sendJson(res, 200, {
      ...(await tmux.launch({ cwd: abs, launcher: preset, purpose: PURPOSE_SERVER })),
      running: false,
    });
  }

  return { list, launch };
}
