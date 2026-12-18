// Fixed wrapper for configured terminal commands. Its only expansion is `"$@"`, which preserves
// each configured argv value; after the command returns, the same PTY becomes the user's login shell.
// Also prepares the environment for the new tmux session.

import { fillTemplate, templateIssue, templateNames } from "./public/lib/template-values.js";

const TERMINAL_SCRIPT =
  'login_shell=$1; shift; trap ":" INT; "$@"; status=$?; trap - INT; printf "\\n[command exited with status %s]\\n" "$status"; exec "$login_shell" -l';

/** @param {string[]} command @param {string} loginShell @returns {string[]} */
export function terminalArgv(command, loginShell) {
  return ["/bin/sh", "-c", TERMINAL_SCRIPT, "cockpit-terminal", loginShell, ...command];
}

/** @typedef {Pick<import("./launcher.mjs").Launcher, "command" | "env">} LaunchFields */

// Validate and fill all tmux arguments together so shared names prompt once. Reserve
// the fixed executable slot even for login shells. Only the values of -e entries vary.
/** @param {LaunchFields} launcher */
function launchFields({ command, env }) {
  return [...(command ?? [""]), ...Object.entries(env ?? {}).map(([key, value]) => `${key}=${value}`)];
}

/** @param {LaunchFields} launcher */
export function launchInputs(launcher) {
  return templateNames(launchFields(launcher));
}

/** @param {LaunchFields} launcher */
export function launchIssue(launcher) {
  const issue = templateIssue(launchFields(launcher));
  if (!issue) return null;
  return `${templateIssue(launcher.command) ? "command" : "env"} ${issue}`;
}

/** @param {LaunchFields} launcher @param {unknown} values @param {new (message: string) => Error} ErrorType */
export function fillLaunch(launcher, values, ErrorType) {
  const fields = fillTemplate(launchFields(launcher), values, ErrorType);
  if (!fields) throw new ErrorType("missing launch fields");
  const env = fields.splice(launcher.command?.length ?? 1);
  // A long-lived tmux server may have inherited a different locale.
  if (launcher.env?.LC_CTYPE === undefined && process.env.LC_CTYPE) env.unshift(`LC_CTYPE=${process.env.LC_CTYPE}`);
  return { command: launcher.command === null ? null : fields, env };
}
