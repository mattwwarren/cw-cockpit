// The session list: one `tmux list-sessions` read turned into the cockpit's terminal records.

import { errMessage, errStderr } from "./errors.mjs";
import { PURPOSE_SERVER, PURPOSE_TERMINAL } from "./public/lib/kinds.js";

// Field separator for `tmux list-sessions -F`. Printable and UTF-8 on purpose: a control
// character such as 0x1f is passed through by tmux 3.3 but printed as the four literal
// characters `\037` by tmux 3.4, so splitting on it silently found nothing on the CI runner.
// U+241F (SYMBOL FOR UNIT SEPARATOR) survives both, given `tmux -u`.
export const LIST_SEPARATOR = "\u241f";
export const NO_SERVER_RE = /no server running|error connecting to|No such file or directory|failed to connect/i;

/**
 * @param {(args: string[]) => Promise<{ stdout: string, stderr: string }>} tmux
 * @param {RegExp} sessionPattern  Sessions whose name does not match are not the cockpit's.
 */
export function createSessionList(tmux, sessionPattern) {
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
    "#{pane_dead_signal}",
  ].join(LIST_SEPARATOR);

  async function rows() {
    let stdout = "";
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
      .filter(([name]) => sessionPattern.test(name));
  }

  return async function list() {
    let found = await rows();
    // tmux 3.4 can lose a pane's SIGCHLD, leaving a dead pane with neither status nor signal.
    // Any later child of the tmux server makes it reap, so give it one and read again.
    if (found.some((r) => r[8] === "1" && !r[9] && !r[10])) {
      // A failure here is not the caller's: the second read reports the state of the server.
      await tmux(["run-shell", "true"]).catch(() => undefined);
      found = await rows();
    }
    return found.map(([name, launcher, label, dir, attached, created, command, purpose, dead, exit]) => ({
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
  };
}
