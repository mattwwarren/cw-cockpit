import { commandAvailable, RequestError, resolveInRoot, SESSION_RE } from "./launcher.mjs";
import { PURPOSE_SERVER } from "./public/lib/kinds.js";
import { loadServerConfig } from "./server-config.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {{ id: string, label: string, command: string[] | null, env?: Record<string, string>, path: string }} ServerLauncher */
/** @typedef {{ name: string, purpose: string, launcher: string, exited: boolean }} TmuxSession */
/** @typedef {{ list: () => Promise<TmuxSession[]>, relaunchServer: (target: { name: string, cwd: string, launcher: ServerLauncher }) => Promise<void> }} Tmux */

/**
 * @param {string} configPath
 * @param {Tmux} tmux
 * @param {(req: IncomingMessage) => Promise<Record<string, unknown>>} readJson
 * @param {(req: IncomingMessage) => void} requireSameOriginJsonPost
 * @param {() => void} requireShellAccess
 * @param {(res: ServerResponse, status: number, body: unknown) => void} sendJson
 */
export function createServerRelaunchHandler(
  configPath,
  tmux,
  readJson,
  requireSameOriginJsonPost,
  requireShellAccess,
  sendJson,
) {
  /** @param {IncomingMessage} req @param {ServerResponse} res */
  return async function handleServerRelaunch(req, res) {
    requireSameOriginJsonPost(req);
    requireShellAccess();
    const body = await readJson(req);
    const name = typeof body.name === "string" ? body.name : "";
    if (!SESSION_RE.test(name)) throw new RequestError("bad session name");
    const session = (await tmux.list()).find((item) => item.name === name);
    if (!session) throw new RequestError("no such session", 404);
    if (session.purpose !== PURPOSE_SERVER) throw new RequestError("not a server session");
    const config = await loadServerConfig(configPath);
    const preset = config.servers.find((server) => server.id === session.launcher);
    if (!preset) throw new RequestError("server command is no longer configured", 404);
    const { abs } = await resolveInRoot(config.root, preset.path);
    if (!(await commandAvailable(preset.command, { cwd: abs })))
      throw new RequestError(
        `${preset.command?.[0] ?? preset.label} was not found on PATH or in the project directory`,
      );
    await tmux.relaunchServer({ name, cwd: abs, launcher: preset });
    sendJson(res, 200, { ok: true });
  };
}
