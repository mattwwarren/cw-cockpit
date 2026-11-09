// How a command's argv reads on a command line. The editor uses the same small quoting format for
// its pasteable Arguments field; parsing only separates values and never invokes a shell.

const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** @param {string} arg */
export function shellQuote(arg) {
  if (arg === "") return "''";
  if (SAFE_WORD.test(arg)) return arg;
  return `'${arg.replaceAll("'", `'\\''`)}'`;
}

/** @param {string[]} args */
export const formatArguments = (args) => args.map(shellQuote).join(" ");

/**
 * Split a pasted argument string. Whitespace separates values; single and double quotes keep
 * whitespace in a value, and backslash escapes the next character outside single quotes.
 * This is tokenization only: no shell expansion, command substitution or execution occurs.
 * @param {string} source
 * @returns {string[]}
 */
export function parseArguments(source) {
  /** @type {string[]} */
  const args = [];
  let value = "";
  let active = false;
  let quote = "";
  let escaped = false;
  for (const char of source) {
    if (escaped) {
      value += char;
      escaped = false;
      continue;
    }
    if (quote !== "'" && char === "\\") {
      escaped = true;
      active = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
      else value += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      active = true;
      continue;
    }
    if (/\s/u.test(char)) {
      if (active) args.push(value);
      value = "";
      active = false;
      continue;
    }
    value += char;
    active = true;
  }
  if (escaped) throw new SyntaxError("Finish the escape with a character.");
  if (quote) throw new SyntaxError(`Close the ${quote === "'" ? "single" : "double"} quote.`);
  if (active) args.push(value);
  return args;
}

/**
 * @param {string[] | null} command  null is a login shell
 * @returns {string}
 */
export function formatCommand(command) {
  if (command === null) return "your login shell";
  return formatArguments(command);
}
