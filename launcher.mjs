// Launcher: workspace tree + configured launch presets, hosted in a private tmux.
//
// Security shape (this module spawns processes on request):
//  - the request names a directory and a preset id; the command comes ONLY from
//    config, as an argv array, never through a shell
//  - directories are realpath-resolved and must sit inside the configured root
//  - session names are server-generated and validated before they reach tmux
//  - tmux runs on a private socket, so the user's own tmux server is never touched

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, readdir, readFile, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, sep } from "node:path";

export const SESSION_RE = /^cockpit-[a-z0-9-]{1,40}$/;
export const SOCKET_RE = /^[a-z0-9-]{1,40}$/;
const LAUNCHER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,30}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HIDDEN_DIRS = new Set(["node_modules", "__pycache__"]);
const MAX_ENTRIES = 500;
// ';' ends a tmux command when it trails an argument, so a directory name that
// carries one could change what tmux runs. Such names are refused outright.
const UNSAFE_NAME_RE = /[;\u0000-\u001f\u007f]/;

export class RequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---- config ----

export const DEFAULT_LAUNCHERS = [
  { id: "claude", label: "Claude", command: ["claude"] },
  { id: "codex", label: "Codex", command: ["codex"] },
  { id: "opencode", label: "OpenCode", command: ["opencode"] },
  { id: "terminal", label: "Terminal", command: null },
];

export function expandHome(p, home = homedir()) {
  if (p === "~") return home;
  return p.startsWith("~/") ? join(home, p.slice(2)) : p;
}

// Whether argv[0] resolves on PATH (or is an executable path). null command =
// the login shell, always available.
export async function commandAvailable(command, pathEnv = process.env.PATH ?? "") {
  if (command === null) return true;
  const bin = command[0];
  const candidates = bin.includes("/")
    ? [bin]
    : pathEnv
        .split(delimiter)
        .filter(Boolean)
        .map((d) => join(d, bin));
  for (const c of candidates) {
    try {
      await access(c, constants.X_OK);
      return true;
    } catch {
      /* next */
    }
  }
  return false;
}

// Validates a parsed config object. Never throws: problems become warnings and
// the offending part falls back to a default, so a typo cannot lock you out.
export function normalizeConfig(raw, { home = homedir() } = {}) {
  const warnings = [];
  const cfg = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  if (raw !== null && raw !== undefined && cfg !== raw) warnings.push("config must be a JSON object; using defaults");

  let root = join(home, "workspace");
  if (cfg.root !== undefined) {
    if (typeof cfg.root === "string" && cfg.root.trim()) root = expandHome(cfg.root.trim(), home);
    else warnings.push("root must be a non-empty string; using ~/workspace");
  }
  if (!isAbsolute(root)) {
    warnings.push(`root must be absolute or start with ~/ (got ${JSON.stringify(root)}); using ~/workspace`);
    root = join(home, "workspace");
  }

  let launchers = DEFAULT_LAUNCHERS.map((l) => ({ ...l, env: {} }));
  if (cfg.launchers !== undefined) {
    const parsed = [];
    const seen = new Set();
    const list = Array.isArray(cfg.launchers) ? cfg.launchers : null;
    if (list === null) warnings.push("launchers must be an array; using defaults");
    for (const [i, l] of (list ?? []).entries()) {
      const where = `launchers[${i}]`;
      if (l === null || typeof l !== "object" || Array.isArray(l)) {
        warnings.push(`${where} must be an object; skipped`);
        continue;
      }
      if (typeof l.id !== "string" || !LAUNCHER_ID_RE.test(l.id)) {
        warnings.push(`${where}.id must match ${LAUNCHER_ID_RE}; skipped`);
        continue;
      }
      if (seen.has(l.id)) {
        warnings.push(`${where}.id "${l.id}" is a duplicate; skipped`);
        continue;
      }
      let command = null;
      if (l.command === null) command = null;
      else if (
        Array.isArray(l.command) &&
        l.command.length > 0 &&
        l.command.every((a) => typeof a === "string") &&
        l.command[0] !== ""
      ) {
        command = l.command;
      } else {
        warnings.push(
          `${where}.command must be null (login shell) or a non-empty argv array of strings, never a shell string; "${l.id}" skipped`,
        );
        continue;
      }
      const env = {};
      if (l.env !== undefined) {
        if (l.env === null || typeof l.env !== "object" || Array.isArray(l.env))
          warnings.push(`${where}.env must be an object; ignored`);
        else {
          for (const [k, v] of Object.entries(l.env)) {
            if (ENV_KEY_RE.test(k) && typeof v === "string") env[k] = v;
            else warnings.push(`${where}.env.${k} ignored (bad name or non-string value)`);
          }
        }
      }
      seen.add(l.id);
      parsed.push({ id: l.id, label: typeof l.label === "string" && l.label ? l.label : l.id, command, env });
    }
    if (list !== null) {
      if (parsed.length === 0) warnings.push("no valid launchers; using defaults");
      else launchers = parsed;
    }
  }

  let def = launchers[0].id;
  if (cfg.default !== undefined) {
    if (typeof cfg.default === "string" && launchers.some((l) => l.id === cfg.default)) def = cfg.default;
    else warnings.push(`default ${JSON.stringify(cfg.default)} is not a configured launcher; using "${def}"`);
  }
  return { root, default: def, launchers, warnings };
}

export async function loadConfig(path, opts = {}) {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return { ...normalizeConfig(undefined, opts), source: "defaults" };
    return {
      ...normalizeConfig(undefined, opts),
      warnings: [`cannot read ${path}: ${err.message}`],
      source: "defaults",
    };
  }
  try {
    return { ...normalizeConfig(JSON.parse(text), opts), source: path };
  } catch (err) {
    const base = normalizeConfig(undefined, opts);
    return { ...base, warnings: [`${path} is not valid JSON (${err.message}); using defaults`], source: "defaults" };
  }
}

// ---- workspace tree ----

// Resolve a root-relative path to a real directory inside root. Rejects
// absolute paths, `..`, NUL/control chars, ';', and symlinks that leave root.
export async function resolveInRoot(root, rel = "") {
  if (typeof rel !== "string") throw new RequestError("path must be a string");
  if (rel.startsWith("/") || rel.startsWith("\\"))
    throw new RequestError("path must be relative to the workspace root");
  const parts = rel.split("/").filter((p) => p !== "" && p !== ".");
  for (const part of parts) {
    if (part === "..") throw new RequestError("path may not contain '..'", 403);
    if (UNSAFE_NAME_RE.test(part)) throw new RequestError("path contains a character that is not allowed");
  }
  let realRoot;
  try {
    realRoot = await realpath(root);
  } catch {
    throw new RequestError(`workspace root ${root} does not exist`, 404);
  }
  let abs;
  try {
    abs = await realpath(join(realRoot, ...parts));
  } catch {
    throw new RequestError("no such directory", 404);
  }
  if (abs !== realRoot && !abs.startsWith(realRoot + sep))
    throw new RequestError("path escapes the workspace root", 403);
  if (!(await stat(abs)).isDirectory()) throw new RequestError("not a directory", 400);
  return { abs, realRoot, rel: parts.join("/") };
}

async function isGitRepo(abs) {
  try {
    await stat(join(abs, ".git"));
    return true;
  } catch {
    return false;
  }
}

async function hasSubdirs(abs) {
  try {
    const kids = await readdir(abs, { withFileTypes: true });
    return kids.some(
      (k) => k.isDirectory() && !k.name.startsWith(".") && !HIDDEN_DIRS.has(k.name) && !UNSAFE_NAME_RE.test(k.name),
    );
  } catch {
    return false;
  }
}

// One level of directories. Symlinks are not followed (they could point out of
// the root); dot-dirs, node_modules and unsafe names are hidden.
export async function listDir(root, rel = "") {
  const { abs, rel: cleanRel } = await resolveInRoot(root, rel);
  const kids = await readdir(abs, { withFileTypes: true });
  const dirs = kids
    .filter(
      (k) => k.isDirectory() && !k.name.startsWith(".") && !HIDDEN_DIRS.has(k.name) && !UNSAFE_NAME_RE.test(k.name),
    )
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
    .slice(0, MAX_ENTRIES);
  const entries = await Promise.all(
    dirs.map(async (d) => {
      const childAbs = join(abs, d.name);
      return {
        name: d.name,
        path: cleanRel ? `${cleanRel}/${d.name}` : d.name,
        git: await isGitRepo(childAbs),
        children: await hasSubdirs(childAbs),
      };
    }),
  );
  return { path: cleanRel, entries, truncated: kids.length > MAX_ENTRIES };
}

// ---- tmux ----

function execP(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 15000, maxBuffer: 4 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        reject(err);
      } else resolve({ stdout, stderr });
    });
  });
}

const NO_SERVER_RE = /no server running|error connecting to|No such file or directory|failed to connect/i;

export function slugOf(dirName) {
  const slug = dirName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return slug || "term";
}

export function createTmux({ socket = "cw-cockpit", conf, run = execP } = {}) {
  if (!SOCKET_RE.test(socket)) throw new Error(`bad tmux socket name: ${socket}`);
  const base = ["-L", socket, "-f", conf];
  const tmux = (args) => run("tmux", [...base, ...args]);

  async function list() {
    const sep = "\u001f";
    const fmt = [
      "#{session_name}",
      "#{@cockpit_launcher}",
      "#{@cockpit_label}",
      "#{@cockpit_dir}",
      "#{session_attached}",
      "#{session_created}",
      "#{pane_current_command}",
    ].join(sep);
    let stdout;
    try {
      ({ stdout } = await tmux(["list-sessions", "-F", fmt]));
    } catch (err) {
      if (NO_SERVER_RE.test(`${err.stderr ?? ""}${err.message}`)) return [];
      throw err;
    }
    return stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(sep))
      .filter(([name]) => SESSION_RE.test(name))
      .map(([name, launcher, label, dir, attached, created, command]) => ({
        name,
        launcher,
        label: label || name,
        dir,
        attached: Number(attached) || 0,
        created: Number(created) * 1000 || null,
        command,
      }));
  }

  async function launch({ cwd, launcher }) {
    const name = `cockpit-${slugOf(basename(cwd))}-${randomBytes(2).toString("hex")}`;
    const args = ["new-session", "-d", "-s", name, "-c", cwd, "-x", "120", "-y", "32", "-e", "COLORTERM=truecolor"];
    for (const [k, v] of Object.entries(launcher.env ?? {})) args.push("-e", `${k}=${v}`);
    // argv goes to tmux as separate arguments after `--`: no shell is involved.
    if (launcher.command !== null) args.push("--", ...launcher.command);
    await tmux(args);
    const label = `${launcher.label} · ${basename(cwd)}`;
    try {
      // set-option takes a target-PANE: `=name` alone does not resolve there, `=name:` does
      // (exact session match, current window/pane).
      const target = `=${name}:`;
      await tmux(["set-option", "-t", target, "@cockpit_launcher", launcher.id]);
      await tmux(["set-option", "-t", target, "@cockpit_label", label]);
      await tmux(["set-option", "-t", target, "@cockpit_dir", cwd]);
    } catch (err) {
      // Only call it a dead command if the session is really gone; otherwise
      // surface the real tmux error instead of a misleading guess.
      let alive = true;
      try {
        await tmux(["has-session", "-t", `=${name}`]);
      } catch {
        alive = false;
      }
      if (alive) throw err;
      throw new RequestError(
        `${launcher.label} exited immediately in ${basename(cwd)} (check the command and its auth)`,
        502,
      );
    }
    return { name, label };
  }

  async function kill(name) {
    if (!SESSION_RE.test(name)) throw new RequestError("bad session name");
    try {
      await tmux(["kill-session", "-t", `=${name}`]);
    } catch (err) {
      if (NO_SERVER_RE.test(`${err.stderr ?? ""}${err.message}`) || /can't find session/i.test(err.stderr ?? "")) {
        throw new RequestError("no such session", 404);
      }
      throw err;
    }
  }

  async function killServer() {
    try {
      await tmux(["kill-server"]);
    } catch {
      /* none running */
    }
  }

  return { list, launch, kill, killServer, socket };
}
