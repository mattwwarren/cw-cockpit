// PATH and locale for apps that were not started from a shell.
//
// On macOS, an app opened from the Dock, Finder or Spotlight inherits launchd's PATH
// (/usr/bin:/bin:/usr/sbin:/sbin), so tmux, claude and cw from Homebrew or a version manager are
// invisible and the cockpit would report them missing. The fix is the usual one: ask the user's
// login shell what its PATH is and merge it in. A terminal launch already has the right PATH and
// is left alone.
//
// The shell is started interactive (-i) because many people set PATH in .zshrc, not .zprofile. A
// shell whose rc files hang (an auto-attaching tmux, a prompt that waits for input) is killed
// after the timeout and the PATH is left as it was. Its output goes to a temp file, not a pipe: a
// background process an rc file starts (an ssh-agent, say) keeps a pipe open after the shell is
// done, and the read would wait for it.

import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

const START = "__CW_COCKPIT_PATH_START__";
const END = "__CW_COCKPIT_PATH_END__";
export const LOGIN_SHELL_TIMEOUT_MS = 5000;

/**
 * Runs the login shell. (A separate type from the installer's tool runner and preflight's: this
 * one reads output through a file and has one job. Merging the three is filed as debt.)
 * @typedef {(command: string, args: string[], options: { timeout: number }) => { status: number | null, stdout: string }} RunShell
 */

/** @type {RunShell} */
const defaultRun = (command, args, { timeout }) => {
  const dir = mkdtempSync(join(tmpdir(), "cw-cockpit-path-"));
  try {
    const file = join(dir, "out");
    const fd = openSync(file, "w");
    let status;
    try {
      // stderr is dropped: rc files print noise there, and the markers handle stdout.
      status = spawnSync(command, args, { timeout, killSignal: "SIGKILL", stdio: ["ignore", fd, "ignore"] }).status;
    } finally {
      closeSync(fd);
    }
    return { status, stdout: readFileSync(file, "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * The shell command that prints PATH between the markers. `${PATH}` is braced on purpose: the end
 * marker starts with identifier characters, so a bare `$PATH` followed by it would be read as one
 * variable name (`$PATH__CW_COCKPIT_PATH_END__`) and print nothing.
 * @returns {string}
 */
export const loginPathCommand = () => `printf '%s' "${START}\${PATH}${END}"`;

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
 * The login shell's PATH, or null when it could not be read: not an absolute path, a non-zero
 * exit or a kill (a shell that hit the timeout has no trustworthy output), or no markers.
 * @param {{ shell: string, run?: RunShell, timeout?: number }} opts
 * @returns {string | null}
 */
export function readLoginPath({ shell, run = defaultRun, timeout = LOGIN_SHELL_TIMEOUT_MS }) {
  if (!isAbsolute(shell)) return null;
  try {
    const result = run(shell, ["-ilc", loginPathCommand()], { timeout });
    return result.status === 0 ? parseLoginPath(result.stdout) : null;
  } catch {
    return null; // no temp dir to write to, say: the PATH stays as it was
  }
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
 * Whether this process was started from a terminal: stdin or stdout is one (a run whose output
 * is piped still counts).
 * @param {{ isTTY?: boolean }[]} [streams]
 * @returns {boolean}
 */
export const startedFromTerminal = (streams = [process.stdin, process.stdout]) =>
  streams.some((stream) => Boolean(stream.isTTY));

/**
 * Merges the login shell's PATH into `env` when this process was not started from a terminal
 * (neither stdin nor stdout is one: a terminal run whose output is piped still counts as a
 * terminal). Only macOS needs this. `force` skips the terminal check (the .app launcher always
 * needs it).
 * @param {{ env?: NodeJS.ProcessEnv, platform?: string, interactive?: boolean, force?: boolean, run?: RunShell }} [opts]
 * @returns {boolean} whether PATH was changed
 */
export function applyLoginPath({
  env = process.env,
  platform = process.platform,
  interactive = startedFromTerminal(),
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

const UTF8 = /utf-?8/i;

/**
 * Gives a macOS process a UTF-8 character locale. An app opened from the Dock or Finder inherits
 * launchd's environment, which has no LANG, and the tmux server and every pane shell inherit that.
 * Programs that run in a pane then read and write text as Mac Roman: `pbcopy` (what Claude Code and
 * codex copy through) stores an em dash as "‚Äî". tmux's own `-u` only fixes how tmux draws; it does
 * not reach the programs in the pane.
 *
 * macOS only: that is where the symptom was seen, and `en_US.UTF-8` always exists there. Elsewhere
 * a locale name may not be installed (older glibc has no `C.UTF-8`), and every shell would then
 * warn at startup.
 *
 * A UTF-8 LC_CTYPE, or LANG with no LC_CTYPE, is left alone. A non-UTF-8 LANG or LC_CTYPE is
 * replaced: the terminal this feeds is UTF-8, so a legacy charset can only garble it. LC_ALL is the
 * one explicit opt-out, because it would override what is set here anyway.
 * @param {{ env?: NodeJS.ProcessEnv, platform?: string }} [opts]
 * @returns {boolean} whether LC_CTYPE was set
 */
export function applyUtf8Locale({ env = process.env, platform = process.platform } = {}) {
  if (platform !== "darwin" || env.LC_ALL) return false;
  if (UTF8.test(env.LC_CTYPE || env.LANG || "")) return false;
  env.LC_CTYPE = "en_US.UTF-8";
  return true;
}

/**
 * The launch environment for an app that may not have been started from a shell: the login PATH
 * and a UTF-8 locale. Every entry point calls this one function, so a new fix lands in one place.
 * @param {Parameters<typeof applyLoginPath>[0]} [opts]
 * @returns {boolean} whether PATH was changed
 */
export function applyLaunchEnv(opts = {}) {
  const pathChanged = applyLoginPath(opts);
  applyUtf8Locale({ env: opts.env, platform: opts.platform });
  return pathChanged;
}
