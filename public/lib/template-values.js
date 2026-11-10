// Launch-time values in argv entries. Replacements stay inside the existing argv element; they
// are never parsed as shell text.

const PLACEHOLDER = /\{\{([a-z0-9][a-z0-9_-]{0,30})\}\}/g;
const VALUE_LIMIT = 4096;

/**
 * Return the placeholder names in first-use order. The executable name is fixed and cannot be a
 * placeholder. Malformed braces fail closed so a typo cannot launch a literal template.
 * @param {string[] | null} command
 * @param {new (message: string) => Error} [ErrorType]
 * @returns {string[]}
 */
export function templateNames(command, ErrorType = Error) {
  if (command === null) return [];
  /** @type {string[]} */
  const names = [];
  const seen = new Set();
  for (const [index, arg] of command.entries()) {
    const matches = [...arg.matchAll(PLACEHOLDER)];
    const residue = arg.replace(PLACEHOLDER, "");
    if (residue.includes("{{") || residue.includes("}}"))
      throw new ErrorType("has an unfinished or invalid {{value}} placeholder");
    if (index === 0 && matches.length) throw new ErrorType("the program cannot contain a {{value}} placeholder");
    for (const match of matches) {
      const name = match[1];
      if (name && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    }
  }
  return names;
}

/** @param {string[] | null} command @returns {string | null} */
export function templateIssue(command) {
  try {
    templateNames(command);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Replace every placeholder with its supplied value, keeping the original argv boundaries.
 * @param {string[] | null} command
 * @param {unknown} values
 * @param {new (message: string) => Error} [ErrorType]
 * @returns {string[] | null}
 */
export function fillTemplate(command, values, ErrorType = Error) {
  const supplied = asValues(values, ErrorType);
  if (command === null) {
    if (Object.keys(supplied).length) throw new ErrorType("this launcher does not accept template values");
    return null;
  }
  const names = templateNames(command, ErrorType);
  if (!names.length) {
    if (Object.keys(supplied).length) throw new ErrorType("this launcher does not accept template values");
    return [...command];
  }
  const missing = names.filter((name) => typeof supplied[name] !== "string" || !supplied[name].trim());
  if (missing.length) throw new ErrorType(`enter a value for ${missing.join(", ")}`);
  const extra = Object.keys(supplied).filter((name) => !names.includes(name));
  if (extra.length) throw new ErrorType(`unexpected template value${extra.length > 1 ? "s" : ""}: ${extra.join(", ")}`);
  for (const name of names) {
    const value = supplied[name];
    if (typeof value !== "string") throw new ErrorType(`value for ${name} must be text`);
    if (value.length > VALUE_LIMIT) throw new ErrorType(`value for ${name} is longer than ${VALUE_LIMIT} characters`);
    if (value.includes("\u0000")) throw new ErrorType(`value for ${name} contains a NUL character`);
  }
  const filled = command.map((arg) =>
    arg.replace(PLACEHOLDER, (_placeholder, name) => /** @type {string} */ (supplied[name])),
  );
  if (filled.some((arg) => arg.includes("\u0000"))) throw new ErrorType("argument contains a NUL character");
  if (filled.some((arg) => arg.endsWith(";")))
    throw new ErrorType("argument ends with ';', which tmux treats as a command separator");
  return filled;
}

/** @param {unknown} value @param {new (message: string) => Error} ErrorType @returns {Record<string, unknown>} */
function asValues(value, ErrorType) {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new ErrorType("template values must be an object");
  return /** @type {Record<string, unknown>} */ (value);
}
