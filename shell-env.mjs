// PATH for apps that were not started from a shell.
//
// On macOS, an app opened from the Dock, Finder or Spotlight inherits launchd's PATH
// (/usr/bin:/bin:/usr/sbin:/sbin), so tmux, claude and cw from Homebrew or a version manager are
// invisible and the cockpit would report them missing. The fix is the usual one: ask the user's
// login shell what its PATH is and merge it in. A terminal launch already has the right PATH and
// is left alone.
//
// The shell is started interactive (-i) because many people set PATH in .zshrc, not .zprofile. A
// shell whose rc files hang (an auto-attaching tmux, a prompt that waits for input) is killed
// after the timeout and the PATH is left as it was.

import { spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";

const START = "__CW_COCKPIT_PATH_START__";
const END = "__CW_COCKPIT_PATH_END__";
const TIMEOUT_MS = 5000;

/**
 * @typedef {(command: string, args: string[], options: { timeout: number }) => { status: number | null, stdout: string }} Run
 */

/** @type {Run} */
const defaultRun = (command, args, { timeout }) => {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout,
    stdio: ["ignore", "pipe", "ignore"], // rc files may print noise to stderr; the markers handle stdout
  });
  return { status: result.status, stdout: result.stdout ?? "" };
};

/**
 * The PATH printed between the markers, or null when they are missing (a shell that did not run
 * the command) or the text between them is empty.
 * @param {string} output
 * @returns {string | null}
 */
export function parseLoginPath(output) {
  const start = output.lastIndexOf(START);
  const end = output.lastIndexOf(END);
  if (start === -1 || end === -1 || end < start) return null;
  const value = output.slice(start + START.length, end).trim();
  return value === "" ? null : value;
}

/**
 * The login shell's PATH, or null when it could not be read.
 * @param {{ shell: string, run?: Run }} opts
 * @returns {string | null}
 */
export function readLoginPath({ shell, run = defaultRun }) {
  if (!isAbsolute(shell)) return null;
  const result = run(shell, ["-ilc", `printf '%s' "${START}$PATH${END}"`], { timeout: TIMEOUT_MS });
  return result.status === 0 ? parseLoginPath(result.stdout) : null;
}

/**
 * The shell's entries first, then the entries only the current PATH has, without repeats.
 * @param {string} loginPath
 * @param {string | undefined} current
 * @returns {string}
 */
export function mergePaths(loginPath, current) {
  const seen = new Set();
  const merged = [];
  for (const entry of [...loginPath.split(":"), ...(current ?? "").split(":")]) {
    if (entry === "" || seen.has(entry)) continue;
    seen.add(entry);
    merged.push(entry);
  }
  return merged.join(":");
}

/**
 * Merges the login shell's PATH into `env` when this process was not started from a terminal.
 * Only macOS needs this. `force` skips the terminal check (the .app launcher always needs it).
 * @param {{ env?: NodeJS.ProcessEnv, platform?: string, interactive?: boolean, force?: boolean, run?: Run }} [opts]
 * @returns {boolean} whether PATH was changed
 */
export function applyLoginPath({
  env = process.env,
  platform = process.platform,
  interactive = Boolean(process.stdout.isTTY),
  force = false,
  run = defaultRun,
} = {}) {
  if (platform !== "darwin" || (interactive && !force)) return false;
  const loginPath = readLoginPath({ shell: env.SHELL || "/bin/zsh", run });
  if (loginPath === null) return false;
  const merged = mergePaths(loginPath, env.PATH);
  if (merged === env.PATH) return false;
  env.PATH = merged;
  return true;
}
