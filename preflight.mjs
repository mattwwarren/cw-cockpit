// Environment checks for the `cw-cockpit` launcher: fail early with an actionable message
// instead of a window that opens and then cannot start a session.
//
//  - tmux >= 3.2 (`new-session -e`): holds every launched session.
//  - python3 >= 3.9: runs the PTY bridge. macOS's system python3 is 3.9, which is why the
//    bridge must stay 3.9-compatible (`from __future__ import annotations`).
//  - claude: not fatal, the Claude presets just show "not installed".

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/** @typedef {{ major: number, minor: number }} Version */
/** @typedef {{ tool: string, level: "ok" | "warn" | "fatal", message: string }} Finding */
/** @typedef {(cmd: string, args: string[]) => { status: number | null, stdout: string, missing: boolean, timedOut?: boolean }} Run */

/** @type {Version} */
export const MIN_TMUX = { major: 3, minor: 2 };
/** @type {Version} */
export const MIN_PYTHON = { major: 3, minor: 9 };

/** Environment variable that turns the automatic Electron download off (see electron-repair.mjs). */
export const OPT_OUT_ENV = "CW_COCKPIT_NO_AUTO_INSTALL";

/**
 * Parses `tmux -V` output: "tmux 3.4", "tmux 3.3a", "tmux next-3.5". Null for "tmux master".
 * @param {string} text
 * @returns {Version | null}
 */
export function parseTmuxVersion(text) {
  const m = /(\d+)\.(\d+)/.exec(text);
  return m?.[1] && m[2] ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}

/**
 * Parses `python3 --version` output: "Python 3.9.25".
 * @param {string} text
 * @returns {Version | null}
 */
export function parsePythonVersion(text) {
  const m = /Python (\d+)\.(\d+)/.exec(text);
  return m?.[1] && m[2] ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}

/**
 * @param {Version} v
 * @param {Version} min
 */
export const atLeast = (v, min) => v.major > min.major || (v.major === min.major && v.minor >= min.minor);

/**
 * @param {string} tool
 * @param {string} platform
 * @returns {string}
 */
export function installHint(tool, platform) {
  if (tool === "claude") return "install Claude Code";
  if (platform === "darwin") {
    return tool === "tmux"
      ? "brew install tmux (or brew upgrade tmux)"
      : "xcode-select --install, or brew install python";
  }
  return tool === "tmux"
    ? "install tmux with your package manager (e.g. sudo apt install tmux)"
    : "install python3 (>= 3.9)";
}

/** @type {Run} */
const defaultRun = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 5000 });
  const code = r.error && "code" in r.error ? r.error.code : undefined;
  // Distinguish "not installed" from "slow": a cold python3 or claude on a loaded Mac can exceed
  // the timeout, and calling that "not found" gives the wrong advice (or blocks a launch).
  return {
    status: r.status,
    stdout: `${r.stdout ?? ""}${r.stderr ?? ""}`,
    missing: code === "ENOENT",
    timedOut: code === "ETIMEDOUT",
  };
};

/**
 * @param {{ run?: Run, platform?: string }} [opts]
 * @returns {Finding[]}
 */
export function checkEnvironment({ run = defaultRun, platform = process.platform } = {}) {
  /** @type {Finding[]} */
  const findings = [];

  const tmux = run("tmux", ["-V"]);
  if (tmux.timedOut) {
    findings.push({ tool: "tmux", level: "warn", message: "tmux did not answer `tmux -V` within 5s; continuing" });
  } else if (tmux.missing) {
    findings.push({ tool: "tmux", level: "fatal", message: `tmux not found: ${installHint("tmux", platform)}` });
  } else if (tmux.status !== 0) {
    findings.push({
      tool: "tmux",
      level: "fatal",
      message: `\`tmux -V\` exited with status ${tmux.status}: ${installHint("tmux", platform)}`,
    });
  } else {
    const v = parseTmuxVersion(tmux.stdout);
    if (v === null) {
      findings.push({
        tool: "tmux",
        level: "warn",
        message: `could not read the tmux version from "${tmux.stdout.trim()}"`,
      });
    } else if (!atLeast(v, MIN_TMUX)) {
      findings.push({
        tool: "tmux",
        level: "fatal",
        message: `tmux ${v.major}.${v.minor} is too old (need ${MIN_TMUX.major}.${MIN_TMUX.minor}+): ${installHint("tmux", platform)}`,
      });
    } else {
      findings.push({ tool: "tmux", level: "ok", message: `tmux ${v.major}.${v.minor}` });
    }
  }

  const python = run("python3", ["--version"]);
  if (python.timedOut) {
    findings.push({
      tool: "python3",
      level: "warn",
      message: "python3 did not answer `python3 --version` within 5s; continuing",
    });
  } else if (python.missing || python.status !== 0) {
    // On macOS without the command line tools, /usr/bin/python3 is a stub that exits non-zero
    // (and pops an install dialog), which is why this is not simply "not found".
    findings.push({
      tool: "python3",
      level: "fatal",
      message: `python3 not usable: ${installHint("python3", platform)}`,
    });
  } else {
    const v = parsePythonVersion(python.stdout);
    if (v !== null && !atLeast(v, MIN_PYTHON)) {
      findings.push({
        tool: "python3",
        level: "fatal",
        message: `python3 ${v.major}.${v.minor} is too old (need ${MIN_PYTHON.major}.${MIN_PYTHON.minor}+): ${installHint("python3", platform)}`,
      });
    } else {
      findings.push({ tool: "python3", level: "ok", message: v ? `python3 ${v.major}.${v.minor}` : "python3" });
    }
  }

  const claude = run("claude", ["--version"]);
  if (claude.timedOut) {
    findings.push({
      tool: "claude",
      level: "warn",
      message: "claude did not answer `claude --version` within 5s; continuing",
    });
  } else if (claude.missing || claude.status !== 0) {
    findings.push({
      tool: "claude",
      level: "warn",
      message: `claude not found on PATH; the Claude presets will show "not installed" (${installHint("claude", platform)})`,
    });
  } else {
    findings.push({ tool: "claude", level: "ok", message: `claude ${claude.stdout.trim()}` });
  }

  return findings;
}

/**
 * Where the Electron binary should be, found by reading the files Electron's own installer
 * writes, WITHOUT loading `electron` itself. Loading it is not a check: its index.js starts a
 * blocking download when the binary is missing, so a "--check" built on it would reach for the
 * network, hang on a bad connection, and could never report "missing". This mirrors its lookup
 * (path.txt, dist/, ELECTRON_OVERRIDE_DIST_PATH).
 * @param {{ packageDir: string, env?: NodeJS.ProcessEnv, exists?: (p: string) => boolean, readFile?: (p: string) => string }} opts
 * @returns {string | null}
 */
export function locateElectron({
  packageDir,
  env = process.env,
  exists = existsSync,
  readFile = (p) => readFileSync(p, "utf8"),
}) {
  const pathFile = join(packageDir, "path.txt");
  const relative = exists(pathFile) ? readFile(pathFile).trim() : "";
  if (env.ELECTRON_OVERRIDE_DIST_PATH) return join(env.ELECTRON_OVERRIDE_DIST_PATH, relative || "electron");
  return relative ? join(packageDir, "dist", relative) : null;
}

/**
 * Whether npm's config has `ignore-scripts` on. Asking npm covers both `.npmrc` and the
 * `npm_config_*` environment; a missing, failing or slow npm counts as not set.
 * @param {Run} run
 * @returns {boolean}
 */
function ignoreScriptsSet(run) {
  const r = run("npm", ["config", "get", "ignore-scripts", "--logs-max=0", "--no-update-notifier"]);
  // a line of its own: stdout carries stderr too, so npm's warnings can precede the answer
  return r.status === 0 && /^true$/m.test(r.stdout);
}

/**
 * What to do about a missing binary. `separator` joins it to the lead sentence.
 * @param {{ script: string, env: NodeJS.ProcessEnv, downloadTried: boolean, separator: ";" | ".", run: Run }} opts
 * @returns {string}
 */
function missingElectronHint({ script, env, downloadTried, separator, run }) {
  if (env.ELECTRON_OVERRIDE_DIST_PATH) {
    return `${separator} ELECTRON_OVERRIDE_DIST_PATH is set, so nothing is downloaded: put the binary there, or unset it`;
  }
  if (env[OPT_OUT_ENV]) {
    return `${separator} ${OPT_OUT_ENV} is set, so a launch will not download it; fetch it with: node ${script}`;
  }
  if (downloadTried) return `${separator} ${separator === "." ? "Fetch" : "fetch"} it with: node ${script}`;
  const note = ignoreScriptsSet(run)
    ? ` (ignore-scripts is set in your npm config; it does not stop that download, so set ${OPT_OUT_ENV}=1 if it should)`
    : "";
  return `${separator} ${separator === "." ? "A" : "a"} \`cw-cockpit\` launch from a terminal downloads it, or fetch it now with: node ${script}${note}`;
}

/**
 * Whether the Electron binary is actually there. A missing one is normal on a fresh install:
 * Electron's package has no install script, so nothing downloads it until a launch or a hand run
 * of its installer. The tmux/python/claude checks cannot see that, so without this `--check`
 * would print all-clear and the real launch would then fail. On success the finding carries the
 * binary's path, so the launcher spawns exactly what was checked.
 * @param {{ packageDir?: string, env?: NodeJS.ProcessEnv, exists?: (p: string) => boolean, readFile?: (p: string) => string, run?: Run, downloadTried?: boolean }} [opts]
 *   `downloadTried`: the automatic download has just run, so do not promise it again.
 * @returns {Finding & { path?: string, installScript?: string }}  `installScript` is set on a
 *   fatal finding that running Electron's own installer would fix.
 */
export function checkElectron({
  packageDir,
  env,
  exists = existsSync,
  readFile,
  run = defaultRun,
  downloadTried = false,
} = {}) {
  let dir = packageDir;
  if (dir === undefined) {
    try {
      // resolve() finds the package without running it
      dir = dirname(createRequire(import.meta.url).resolve("electron/package.json"));
    } catch {
      return {
        tool: "electron",
        level: "fatal",
        message: "the electron package is not installed: reinstall cw-cockpit",
      };
    }
  }
  const script = join(dir, "install.js");
  // Resolve the environment once so the lookup and the repair decision cannot disagree. Running
  // install.js only helps when the lookup then looks where it writes: with an override dir set
  // the binary is expected elsewhere, and a download would not fix anything.
  const lookupEnv = env ?? process.env;
  const installScript = lookupEnv.ELECTRON_OVERRIDE_DIST_PATH ? undefined : script;
  const binary = locateElectron({ packageDir: dir, env: lookupEnv, exists, readFile });
  if (binary !== null && exists(binary)) return { tool: "electron", level: "ok", message: "electron", path: binary };
  // built only here, so a present binary never spawns npm
  const hint = missingElectronHint({
    script,
    env: lookupEnv,
    downloadTried,
    separator: binary === null ? ";" : ".",
    run,
  });
  const lead =
    binary === null
      ? "Electron's binary was never downloaded. A fresh install has none"
      : `Electron binary missing at ${binary}`;
  return { tool: "electron", level: "fatal", message: `${lead}${hint}`, installScript };
}

/** @param {Finding[]} findings */
export const hasFatal = (findings) => findings.some((f) => f.level === "fatal");

/**
 * @param {Finding[]} findings
 * @param {{ all?: boolean }} [opts]  By default only problems are shown.
 * @returns {string[]}
 */
export function formatFindings(findings, { all = false } = {}) {
  const mark = { ok: "ok   ", warn: "warn ", fatal: "FAIL " };
  return findings.filter((f) => all || f.level !== "ok").map((f) => `${mark[f.level]} ${f.message}`);
}
