// Fixed wrapper for configured terminal commands. Its only expansion is `"$@"`, which preserves
// each configured argv value; after the command returns, the same PTY becomes the user's login shell.

const TERMINAL_SCRIPT =
  'login_shell=$1; shift; trap ":" INT; "$@"; status=$?; trap - INT; printf "\\n[command exited with status %s]\\n" "$status"; exec "$login_shell" -l';

/** @param {string[]} command @param {string} loginShell @returns {string[]} */
export function terminalArgv(command, loginShell) {
  return ["/bin/sh", "-c", TERMINAL_SCRIPT, "cockpit-terminal", loginShell, ...command];
}
