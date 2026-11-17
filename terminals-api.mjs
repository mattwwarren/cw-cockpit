// The cockpit terminals' API: list them (and the ended ones that can be resumed), kill one, and
// resume one that ended with its tmux server (a reboot). Resuming starts the terminal's launcher
// again under the same tmux name, so the saved layout still points at it; a Claude Code terminal
// resumes its conversation (`--resume <id>`) in the directory that conversation ran in.

import { realpath } from "node:fs/promises";
import { relative, sep } from "node:path";
import { commandAvailable, loadConfig, RequestError, resolveInRoot, SESSION_RE } from "./launcher.mjs";
import { launcherSummaries } from "./launcher-summaries.mjs";
import { templateNames } from "./public/lib/template-values.js";
import { createSessionRecords, readClaudeSessions, resumeArgv } from "./session-records.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {import("./launcher.mjs").Launcher} Launcher */
/** @typedef {{ name: string, purpose: string, launcher: string, label: string, dir: string, exited: boolean }} TmuxSession */
/**
 * @typedef {object} Tmux
 * @property {() => Promise<TmuxSession[]>} list
 * @property {(target: { cwd: string, launcher: Launcher, values?: unknown, name?: string, label?: string }) => Promise<{ name: string, label: string }>} launch
 * @property {(name: string) => Promise<void>} kill
 */
/** @typedef {ReturnType<typeof import("./session-records.mjs").createSessionRecords>} Records */

/**
 * The workspace directory to resume in: the conversation's own directory (a `claude -w` worktree)
 * when it still exists inside the root, else the directory the terminal was launched in.
 * @param {string} root
 * @param {string[]} candidates  absolute directories, best first
 */
async function resumeDir(root, candidates) {
  const { realRoot } = await resolveInRoot(root, "");
  for (const dir of candidates) {
    const rel = relative(realRoot, dir);
    if (rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith(sep)) continue;
    try {
      return (await resolveInRoot(root, rel.split(sep).join("/"))).abs;
    } catch {
      // gone, or not a directory any more: try the next one
    }
  }
  throw new RequestError(`the terminal's directory no longer exists: ${candidates.at(-1)}`, 404);
}

/**
 * @param {object} deps
 * @param {string} deps.configPath
 * @param {Tmux} deps.tmux
 * @param {Records} [deps.records]  what ran in each terminal; by default the operator's own file and
 *   Claude Code's session files, both redirectable (COCKPIT_SESSION_RECORDS, COCKPIT_CLAUDE_SESSIONS)
 *   so a test never reads or writes the operator's
 * @param {boolean} deps.shellAccess
 * @param {(req: IncomingMessage) => Promise<Record<string, unknown>>} deps.readJson
 * @param {(req: IncomingMessage) => void} deps.requireSameOriginJsonPost
 * @param {() => void} deps.requireShellAccess
 * @param {(res: ServerResponse, status: number, body: unknown) => void} deps.sendJson
 */
export function createTerminalsApi({
  configPath,
  tmux,
  records = createSessionRecords({
    file: process.env.COCKPIT_SESSION_RECORDS,
    readClaude: () => readClaudeSessions(process.env.COCKPIT_CLAUDE_SESSIONS),
  }),
  shellAccess,
  readJson,
  requireSameOriginJsonPost,
  requireShellAccess,
  sendJson,
}) {
  /** @param {IncomingMessage} _req @param {ServerResponse} res */
  async function list(_req, res) {
    if (!shellAccess) return sendJson(res, 200, { terminals: [], ended: [] });
    const terminals = await tmux.list();
    // The record is a convenience: failing to keep it never fails the listing.
    await records.observe(terminals).catch((err) => console.error(`cw-cockpit: session records: ${err}`));
    const ended = await records.ended(new Set(terminals.map((t) => t.name))).catch(() => []);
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
    const { abs } = await resolveInRoot(cfg.root, typeof body.path === "string" ? body.path : "");
    sendJson(res, 200, await tmux.launch({ cwd: abs, launcher, values: body.values }));
  }

  /** @param {IncomingMessage} req @param {ServerResponse} res */
  async function kill(req, res) {
    requireSameOriginJsonPost(req);
    requireShellAccess();
    const body = await readJson(req);
    const name = typeof body.name === "string" ? body.name : "";
    await tmux.kill(name);
    // Closed on purpose: not one to offer back after a reboot.
    await records.forget(name);
    sendJson(res, 200, { ok: true });
  }

  /** @param {IncomingMessage} req @param {ServerResponse} res */
  async function resume(req, res) {
    requireSameOriginJsonPost(req);
    requireShellAccess();
    const body = await readJson(req);
    const name = typeof body.name === "string" ? body.name : "";
    if (!SESSION_RE.test(name)) throw new RequestError("bad session name");
    const record = await records.get(name);
    if (!record) throw new RequestError("nothing was recorded for this terminal, so it cannot be resumed", 404);
    const live = (await tmux.list()).find((t) => t.name === name);
    if (live) return sendJson(res, 200, { name, label: live.label, resumed: false });
    const cfg = await loadConfig(configPath);
    const launcher = cfg.launchers.find((l) => l.id === record.launcher);
    if (!launcher) throw new RequestError(`launcher "${record.launcher}" is no longer configured`, 404);
    if (templateNames(launcher.command, RequestError).length > 0)
      throw new RequestError(
        `${launcher.label} asks for values when it starts; start it again from the directory menu`,
      );
    const command = resumeArgv(launcher.command, record.claude);
    const cwd = await resumeDir(cfg.root, record.claude ? [record.claude.cwd, record.dir] : [record.dir]);
    if (!(await commandAvailable(command, { cwd })))
      throw new RequestError(`${command?.[0] ?? launcher.label} was not found on PATH`);
    const started = await tmux.launch({ cwd, launcher: { ...launcher, command }, name, label: record.label });
    sendJson(res, 200, { ...started, resumed: true, conversation: record.claude !== null });
  }

  return { launchers, list, launch, kill, resume };
}
