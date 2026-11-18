// Launcher: workspace tree + configured launch presets, hosted in a private tmux.
//
// Security shape (this module spawns processes on request):
//  - the request names a directory and a preset id; the command comes ONLY from
//    config, as an argv array, and its strings are never parsed as shell source
//  - directories are realpath-resolved and must sit inside the configured root
//  - session names are server-generated and validated before they reach tmux
//  - tmux runs on a private socket, so the user's own tmux server is never touched

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { access, readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, resolve, sep } from "node:path";
import { errCode, errMessage, errStderr, isJsonObject } from "./errors.mjs";
import { terminalArgv } from "./launcher-terminal.mjs";
import { ENV_NAME_RE, ID_RE } from "./public/lib/identifiers.js";
import { PURPOSE_SERVER, PURPOSE_TERMINAL } from "./public/lib/kinds.js";
import { fillTemplate, templateIssue } from "./public/lib/template-values.js";
import { createServerRelauncher } from "./server-relaunch.mjs";

/**
 * An argv-only launch preset. `command: null` starts in the login shell; an argv command returns
 * to the login shell when it exits.
 * @typedef {object} Launcher
 * @property {string} id
 * @property {string} label
 * @property {string[] | null} command
 * @property {Record<string, string>} [env]
 */

/**
 * @typedef {object} Config
 * @property {string} root
 * @property {string} default
 * @property {Launcher[]} launchers
 * @property {string[]} warnings
 */

/**
 * @typedef {object} ExecResult
 * @property {string} stdout
 * @property {string} stderr
 */

/**
 * @typedef {object} ExecOpts
 * @property {string} [cwd]
 * @property {number} [timeout]
 * @property {number} [maxBuffer]
 * @property {NodeJS.ProcessEnv} [env]
 */

/** @typedef {(file: string, args: string[], opts?: ExecOpts) => Promise<ExecResult>} Run */

/** @typedef {import("./errors.mjs").JsonObject} JsonObject */

// Field separator for `tmux list-sessions -F`. Printable and UTF-8 on purpose: a control
// character such as 0x1f is passed through by tmux 3.3 but printed as the four literal
// characters `\037` by tmux 3.4, so splitting on it silently found nothing on the CI runner.
// U+241F (SYMBOL FOR UNIT SEPARATOR) survives both, given `tmux -u`.
export const LIST_SEPARATOR = "\u241f";
export const DEFAULT_TMUX_SOCKET = "cw-cockpit"; // the operator's own; tests run on sockets of their own
export const SESSION_RE = /^cockpit-[a-z0-9-]{1,40}$/;
export const SOCKET_RE = /^[a-z0-9-]{1,40}$/;
const HIDDEN_DIRS = new Set(["node_modules", "__pycache__"]);
const MAX_ENTRIES = 500;
// ';' ends a tmux command when it trails an argument, so a directory name that
// carries one could change what tmux runs. Such names, and control characters,
// are refused outright.
/** @param {string} name */
function isUnsafeName(name) {
  for (const ch of name) {
    const code = ch.charCodeAt(0);
    if (ch === ";" || code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export class RequestError extends Error {
  /**
   * @param {string} message
   * @param {number} [status]
   */
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---- config ----

/** @type {Launcher[]} */
export const DEFAULT_LAUNCHERS = [
  { id: "claude", label: "Claude", command: ["claude"] },
  { id: "codex", label: "Codex", command: ["codex"] },
  { id: "opencode", label: "OpenCode", command: ["opencode"] },
  { id: "terminal", label: "Terminal", command: null },
];

/**
 * @param {string} p
 * @param {string} [home]
 */
export function expandHome(p, home = homedir()) {
  if (p === "~") return home;
  return p.startsWith("~/") ? join(home, p.slice(2)) : p;
}

// Whether argv[0] resolves on PATH (or is an executable path). null command =
// the login shell, always available.
/**
 * @param {string[] | null} command
 * @param {{pathEnv?: string, cwd?: string}} [opts]
 * @returns {Promise<boolean>}
 */
export async function commandAvailable(command, { pathEnv = process.env.PATH ?? "", cwd = process.cwd() } = {}) {
  if (command === null) return true;
  const bin = command[0];
  const candidates = bin.includes("/")
    ? [isAbsolute(bin) ? bin : resolve(cwd, bin)]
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

/**
 * @param {unknown} v
 * @returns {v is string[]}
 */
function isStringArray(v) {
  return Array.isArray(v) && v.every((a) => typeof a === "string");
}

/**
 * The keys the config loader reads. Exported so the editor's stricter validation (which
 * rejects unknown keys the loader would silently ignore) cannot drift from the loader:
 * test/launcher.test.mjs fails if normalizeConfig reads a key that is not listed here.
 */
export const CONFIG_KEYS = {
  top: ["root", "default", "launchers"],
  launcher: ["id", "label", "command", "env"],
};

/**
 * Why a string cannot safely reach `tmux new-session`, or null. An argument that is exactly
 * ";" or ends in ";" is treated by tmux as the end of the command, so whatever follows would
 * be parsed as a TMUX command (a way to smuggle one in through the config); and a NUL cannot
 * be passed to a process at all (every launch of that preset would fail).
 * @param {string} value
 * @returns {string | null}
 */
function unsafeArg(value) {
  if (value.includes("\u0000")) return "contains a NUL character";
  if (value.endsWith(";")) return "ends with ';', which tmux treats as a command separator";
  return null;
}

// Validates a parsed config object. Never throws: problems become warnings and
// the offending part falls back to a default, so a typo cannot lock you out.
/**
 * @param {unknown} raw
 * @param {{ home?: string }} [opts]
 * @returns {Config}
 */
export function normalizeConfig(raw, { home = homedir() } = {}) {
  /** @type {string[]} */
  const warnings = [];
  const cfg = isJsonObject(raw) ? raw : {};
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

  /** @type {Launcher[]} */
  let launchers = DEFAULT_LAUNCHERS.map((l) => ({ ...l, env: {} }));
  if (cfg.launchers !== undefined) {
    /** @type {Launcher[]} */
    const parsed = [];
    /** @type {Set<string>} */
    const seen = new Set();
    /** @type {unknown[] | null} */
    const list = Array.isArray(cfg.launchers) ? cfg.launchers : null;
    if (list === null) warnings.push("launchers must be an array; using defaults");
    for (const [i, l] of (list ?? []).entries()) {
      const where = `launchers[${i}]`;
      if (!isJsonObject(l)) {
        warnings.push(`${where} must be an object; skipped`);
        continue;
      }
      if (typeof l.id !== "string" || !ID_RE.test(l.id)) {
        warnings.push(`${where}.id must match ${ID_RE}; skipped`);
        continue;
      }
      if (seen.has(l.id)) {
        warnings.push(`${where}.id "${l.id}" is a duplicate; skipped`);
        continue;
      }
      /** @type {string[] | null} */
      let command = null;
      if (l.command === null) command = null;
      else if (isStringArray(l.command) && l.command.length > 0 && l.command[0] !== "") {
        const bad = l.command.map(unsafeArg).find((m) => m !== null);
        if (bad) {
          warnings.push(`${where}.command ${bad}; "${l.id}" skipped`);
          continue;
        }
        if (l.command[0]?.includes("=")) {
          // `env -- NAME=VALUE ...` would treat it as an assignment, not a program.
          warnings.push(`${where}.command[0] is the program and may not contain '='; "${l.id}" skipped`);
          continue;
        }
        command = l.command;
      } else {
        warnings.push(
          `${where}.command must be null (login shell) or a non-empty argv array of strings, never a shell string; "${l.id}" skipped`,
        );
        continue;
      }
      const issue = templateIssue(command);
      if (issue) warnings.push(`${where}.command ${issue}; "${l.id}" skipped`);
      if (issue) continue;
      /** @type {Record<string, string>} */
      const env = {};
      if (l.env !== undefined) {
        if (!isJsonObject(l.env)) warnings.push(`${where}.env must be an object; ignored`);
        else {
          for (const [k, v] of Object.entries(l.env)) {
            if (!ENV_NAME_RE.test(k) || typeof v !== "string") {
              warnings.push(`${where}.env.${k} ignored (bad name or non-string value)`);
            } else if (unsafeArg(v)) {
              warnings.push(`${where}.env.${k} ignored (value ${unsafeArg(v)})`);
            } else env[k] = v;
          }
        }
      }
      seen.add(l.id);
      const label = typeof l.label === "string" && l.label ? l.label : l.id;
      if (label.includes("\u0000")) {
        warnings.push(`${where}.label contains a NUL character; "${l.id}" skipped`);
        continue;
      }
      parsed.push({ id: l.id, label, command, env });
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

/**
 * @param {string} path
 * @param {{ home?: string }} [opts]
 */
export async function loadConfig(path, opts = {}) {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if (errCode(err) === "ENOENT") return { ...normalizeConfig(undefined, opts), source: "defaults" };
    return {
      ...normalizeConfig(undefined, opts),
      warnings: [`cannot read ${path}: ${errMessage(err)}`],
      source: "defaults",
    };
  }
  try {
    return { ...normalizeConfig(JSON.parse(text), opts), source: path };
  } catch (err) {
    const base = normalizeConfig(undefined, opts);
    return {
      ...base,
      warnings: [`${path} is not valid JSON (${errMessage(err)}); using defaults`],
      source: "defaults",
    };
  }
}

// ---- workspace tree ----

// Resolve a root-relative path to a real directory inside root. Rejects
// absolute paths, `..`, NUL/control chars, ';', and symlinks that leave root.
/**
 * @param {string} root
 * @param {unknown} [rel]  Validated here: callers pass request-controlled values.
 * @returns {Promise<{ abs: string, realRoot: string, rel: string }>}
 */
export async function resolveInRoot(root, rel = "") {
  if (typeof rel !== "string") throw new RequestError("path must be a string");
  if (rel.startsWith("/") || rel.startsWith("\\"))
    throw new RequestError("path must be relative to the workspace root");
  const parts = rel.split("/").filter((p) => p !== "" && p !== ".");
  for (const part of parts) {
    if (part === "..") throw new RequestError("path may not contain '..'", 403);
    if (isUnsafeName(part)) throw new RequestError("path contains a character that is not allowed");
  }
  /** @type {string} */
  let realRoot;
  try {
    realRoot = await realpath(root);
  } catch {
    throw new RequestError(`workspace root ${root} does not exist`, 404);
  }
  /** @type {string} */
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

/** @param {string} abs */
async function isGitRepo(abs) {
  try {
    await stat(join(abs, ".git"));
    return true;
  } catch {
    return false;
  }
}

/** @param {string} abs */
async function hasSubdirs(abs) {
  try {
    const kids = await readdir(abs, { withFileTypes: true });
    return kids.some(
      (k) => k.isDirectory() && !k.name.startsWith(".") && !HIDDEN_DIRS.has(k.name) && !isUnsafeName(k.name),
    );
  } catch {
    return false;
  }
}

// One level of directories. Symlinks are not followed (they could point out of
// the root); dot-dirs, node_modules and unsafe names are hidden.
/**
 * @param {string} root
 * @param {string} [rel]
 */
export async function listDir(root, rel = "") {
  const { abs, rel: cleanRel } = await resolveInRoot(root, rel);
  const kids = await readdir(abs, { withFileTypes: true });
  const dirs = kids
    .filter((k) => k.isDirectory() && !k.name.startsWith(".") && !HIDDEN_DIRS.has(k.name) && !isUnsafeName(k.name))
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

/**
 * @type {Run}
 */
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

/** @param {string} dirName */
export function slugOf(dirName) {
  const slug = dirName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return slug || "term";
}

/**
 * The environment for a process that runs a tmux client: the given env minus TMUX and TMUX_PANE.
 * @param {NodeJS.ProcessEnv} source
 * @returns {NodeJS.ProcessEnv}
 */
export function tmuxClientEnv(source) {
  const { TMUX: _tmux, TMUX_PANE: _pane, ...rest } = source;
  return rest;
}

/**
 * @param {object} opts
 * @param {string} [opts.socket]
 * @param {string} opts.conf  tmux config file passed as `-f`.
 * @param {Run} [opts.run]
 */
export function createTmux({ socket = DEFAULT_TMUX_SOCKET, conf, run = execP }) {
  if (!SOCKET_RE.test(socket)) throw new Error(`bad tmux socket name: ${socket}`);
  // -u forces UTF-8. Without it, in a locale-less environment (CI, containers, a
  // desktop-launched app) tmux replaces every non-ASCII character in its output,
  // and the control-character separator used by list(), with "_".
  const base = ["-u", "-L", socket, "-f", conf];
  // A tmux client refuses to attach with "sessions should be nested with care" when TMUX is set
  // and its tty matches one of the server's pane ttys (a recycled pty name is enough). The cockpit
  // is often started from a cockpit terminal, so no client may inherit these. The panes' own
  // TMUX/TMUX_PANE are set by tmux itself, so shells launched here are unaffected.
  /** @param {string[]} args */
  const tmux = (args) => run("tmux", [...base, ...args], { env: tmuxClientEnv(process.env) });

  async function list() {
    const fmt = [
      "#{session_name}",
      "#{@cockpit_launcher}",
      "#{@cockpit_label}",
      "#{@cockpit_dir}",
      "#{session_attached}",
      "#{session_created}",
      "#{pane_current_command}",
      "#{@cockpit_purpose}",
      "#{pane_dead}",
      "#{pane_dead_status}",
    ].join(LIST_SEPARATOR);
    /** @type {string} */
    let stdout;
    try {
      ({ stdout } = await tmux(["list-sessions", "-F", fmt]));
    } catch (err) {
      if (NO_SERVER_RE.test(`${errStderr(err)}${errMessage(err)}`)) return [];
      throw err;
    }
    return stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(LIST_SEPARATOR))
      .filter(([name]) => SESSION_RE.test(name))
      .map(([name, launcher, label, dir, attached, created, command, purpose, dead, exit]) => ({
        name,
        launcher,
        label: label || name,
        dir,
        attached: Number(attached) || 0,
        created: Number(created) * 1000 || null,
        command,
        purpose: purpose === PURPOSE_SERVER ? PURPOSE_SERVER : PURPOSE_TERMINAL,
        exited: dead === "1",
        exitCode: dead === "1" && exit !== "" && exit !== undefined ? Number(exit) : null,
      }));
  }

  /** @param {{cwd:string,launcher:Launcher,purpose?:typeof PURPOSE_SERVER|typeof PURPOSE_TERMINAL,values?:unknown,name?:string,label?:string}} target  name/label: keep a resumed session's own (terminals-api.mjs) */
  async function launch({ cwd, launcher, purpose = PURPOSE_TERMINAL, values, name: fixedName, label: fixedLabel }) {
    const command = fillTemplate(launcher.command, values, RequestError);
    const name = fixedName ?? `cockpit-${slugOf(basename(cwd))}-${randomBytes(2).toString("hex")}`;
    const args = ["new-session", "-d", "-s", name, "-c", cwd, "-x", "120", "-y", "32", "-e", "COLORTERM=truecolor"];
    // The cockpit's tmux server outlives the app, so it may have started before the app had a UTF-8
    // locale and its panes would never get one from the server. Name it for this session.
    if (process.env.LC_CTYPE) args.push("-e", `LC_CTYPE=${process.env.LC_CTYPE}`);
    for (const [k, v] of Object.entries(launcher.env ?? {})) args.push("-e", `${k}=${v}`);
    // The wrapper invokes configured argv as `"$@"` and replaces itself with a login shell on exit.
    const serverCommand = purpose === PURPOSE_SERVER ? command : null;
    if (serverCommand) {
      // Hold the pane until retention and metadata are installed, even for an immediate failure.
      args.push("--", "/usr/bin/env", "--", "sleep", "86400");
    } else if (command !== null) {
      args.push("--", ...terminalArgv(command, process.env.SHELL || "/bin/sh"));
    }
    await tmux(args);
    const label = fixedLabel ?? `${launcher.label} · ${basename(cwd)}`;
    try {
      // set-option requires the exact pane target `=name:`; `=name` does not resolve there.
      const target = `=${name}:`;
      await tmux(["set-option", "-t", target, "@cockpit_launcher", launcher.id]);
      await tmux(["set-option", "-t", target, "@cockpit_label", label]);
      await tmux(["set-option", "-t", target, "@cockpit_dir", cwd]);
      await tmux(["set-option", "-t", target, "@cockpit_purpose", purpose]);
      if (serverCommand) {
        await tmux(["set-option", "-w", "-t", target, "remain-on-exit", "on"]);
        // Hide the dead-pane footer so resize and attach do not hide short diagnostics.
        await tmux(["set-option", "-w", "-t", target, "remain-on-exit-format", ""]);
        await tmux(["respawn-pane", "-k", "-t", target, "--", "/usr/bin/env", "--", ...serverCommand]);
      }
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

  /** @param {string} name */
  async function kill(name) {
    if (!SESSION_RE.test(name)) throw new RequestError("bad session name");
    try {
      await tmux(["kill-session", "-t", `=${name}`]);
    } catch (err) {
      if (NO_SERVER_RE.test(`${errStderr(err)}${errMessage(err)}`) || /can't find session/i.test(errStderr(err))) {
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

  const relaunchServer = createServerRelauncher(list, tmux, SESSION_RE, PURPOSE_SERVER, RequestError);
  return { list, launch, relaunchServer, kill, killServer, socket };
}
