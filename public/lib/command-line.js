// How a command's argv reads on a command line. Display only: the server always runs the argv
// directly, never through a shell, so this quoting exists to make the preview unambiguous.

const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** @param {string} arg */
export function shellQuote(arg) {
  if (arg === "") return "''";
  if (SAFE_WORD.test(arg)) return arg;
  return `'${arg.replaceAll("'", `'\\''`)}'`;
}

/**
 * @param {string[] | null} command  null is a login shell
 * @returns {string}
 */
export function formatCommand(command) {
  if (command === null) return "your login shell";
  return command.map(shellQuote).join(" ");
}
