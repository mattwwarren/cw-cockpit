// Fixed wrapper for configured terminal commands. Its only expansion is `"$@"`, which preserves
// each configured argv value; after the command returns, the same PTY becomes the user's login shell.
// Also the environment a new terminal session names for itself (`sessionLocale`).

const TERMINAL_SCRIPT =
  'login_shell=$1; shift; trap ":" INT; "$@"; status=$?; trap - INT; printf "\\n[command exited with status %s]\\n" "$status"; exec "$login_shell" -l';

/** @param {string[]} command @param {string} loginShell @returns {string[]} */
export function terminalArgv(command, loginShell) {
  return ["/bin/sh", "-c", TERMINAL_SCRIPT, "cockpit-terminal", loginShell, ...command];
}

/**
 * The locale a new session's shell starts with. The cockpit's tmux server outlives the app, so it
 * may have started before the app had a UTF-8 locale, and panes inherit the server's environment,
 * not the client's. Naming it for the session makes it independent of when the server started.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Record<string, string>}
 */
export function sessionLocale(env = process.env) {
  return env.LC_CTYPE ? { LC_CTYPE: env.LC_CTYPE } : {};
}
