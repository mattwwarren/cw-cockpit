// Environment checks for the `cw-cockpit` launcher: fail early with an actionable message
// instead of a window that opens and then cannot start a session.
//
//  - tmux >= 3.2 (`new-session -e`): holds every launched session.
//  - python3 >= 3.9: runs the PTY bridge. macOS's system python3 is 3.9, which is why the
//    bridge must stay 3.9-compatible (`from __future__ import annotations`).
//  - claude: not fatal, the Claude presets just show "not installed".

import { spawnSync } from "node:child_process";

/** @typedef {{ major: number, minor: number }} Version */
/** @typedef {{ tool: string, level: "ok" | "warn" | "fatal", message: string }} Finding */
/** @typedef {(cmd: string, args: string[]) => { status: number | null, stdout: string, missing: boolean }} Run */

/** @type {Version} */
export const MIN_TMUX = { major: 3, minor: 2 };
/** @type {Version} */
export const MIN_PYTHON = { major: 3, minor: 9 };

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
  return { status: r.status, stdout: `${r.stdout ?? ""}${r.stderr ?? ""}`, missing: r.error !== undefined };
};

/**
 * @param {{ run?: Run, platform?: string }} [opts]
 * @returns {Finding[]}
 */
export function checkEnvironment({ run = defaultRun, platform = process.platform } = {}) {
  /** @type {Finding[]} */
  const findings = [];

  const tmux = run("tmux", ["-V"]);
  if (tmux.missing || tmux.status !== 0) {
    findings.push({ tool: "tmux", level: "fatal", message: `tmux not found: ${installHint("tmux", platform)}` });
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
  if (python.missing || python.status !== 0) {
    findings.push({
      tool: "python3",
      level: "fatal",
      message: `python3 not found: ${installHint("python3", platform)}`,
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
  if (claude.missing || claude.status !== 0) {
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
