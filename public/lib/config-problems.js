// Turns the server's validation problems (plain strings such as `launchers[1].command must be ...`)
// into messages placed by field, so the editor can show each one under the control it is about.
// The server stays the only validator, with two checks made here too: environment variable rows, which the
// saved JSON (an object) cannot express while they are being typed, and keybindings, whose rules are shared
// code (lib/keybindings.js), so a clash shows as soon as it is made and goes as soon as it is fixed.

import { MODES } from "./config-doc.js";
import { ENV_NAME_RE } from "./identifiers.js";
import { resolveKeybindings } from "./keybindings.js";

/**
 * @typedef {Record<string, string[]>} FieldProblems  field name to messages
 * @typedef {{ general: FieldProblems, items: Record<string, FieldProblems>, count: number }} Problems
 */

/** @returns {Problems} */
export const noProblems = () => ({ general: {}, items: {}, count: 0 });

/** Sentence-case a server fragment and drop the "; skipped" / "; using ..." tails. @param {string} text */
function tidy(text) {
  const cut = text
    .replace(/;\s*(?:"[^"]*"\s+)?(?:skipped|ignored)\s*$/, "")
    .replace(/;\s*using\s.*$/, "")
    .trim();
  return cut.charAt(0).toUpperCase() + cut.slice(1);
}

/**
 * The message for one field. A few server texts are written for config authors; they are put in
 * the words of the form instead.
 * @param {string} field @param {string} text
 */
function say(field, text) {
  if (/non-empty argv array/.test(text)) return "Enter the program to run.";
  if (/may not contain '='/.test(text)) return "The program name cannot contain “=”.";
  if (field === "id" && /must match/.test(text)) {
    return "Use lowercase letters, digits, “-” and “_”, starting with a letter or digit, up to 31 characters.";
  }
  if (field === "id" && /duplicate/.test(text)) return "Another entry already uses this ID.";
  return tidy(text);
}

/** @param {FieldProblems} target @param {string} field @param {string} message */
function put(target, field, message) {
  const list = target[field] ?? [];
  if (!list.includes(message)) list.push(message);
  target[field] = list;
}

/** The General item's fields a problem can name: the root, the default launcher and each setting path. @param {string[]} paths */
function generalFieldPattern(paths) {
  const names = ["root", "default", ...paths].map((name) => name.replaceAll(".", "\\."));
  return new RegExp(`^(${names.join("|")})\\b`);
}

/**
 * Places each server problem on the item and field it names; everything else is "general".
 * @param {string[]} problems
 * @param {import("./config-doc.js").Doc} doc
 * @param {import("./config-doc.js").ModeName} modeName
 * @param {string[]} [paths]  the schema's setting paths (lib/config-schema.js), which problems may name
 * @returns {Problems}
 */
export function placeProblems(problems, doc, modeName, paths = []) {
  const generalField = generalFieldPattern(paths);
  const collection = MODES[modeName].collection;
  const itemRef = new RegExp(`^${collection}\\[(\\d+)\\](.*)$`, "s");
  const result = noProblems();
  for (const problem of problems) {
    // Kept word for word: the message starts with the shortcut's path (`keybindings.<id>.<platform>: ...`).
    if (/^keybindings[.:]/.test(problem)) {
      put(result.general, "keybindings", problem);
      continue;
    }
    const ref = itemRef.exec(problem);
    const item = ref ? doc.items[Number(ref[1])] : undefined;
    if (ref && item) {
      let rest = (ref[2] ?? "").replace(/^:\s*/, "");
      // A server command is checked as a one-launcher config, so its inner problems say launchers[0].
      rest = rest.replace(/^launchers\[0\]/, "");
      const field = /^\.(id|label|command|path|env)\b/.exec(rest)?.[1] ?? "item";
      const message = say(field, rest.replace(/^\.\w+(?:\[\d+\]|\.\S+)?:?\s*/, "") || rest);
      result.items[item.key] ??= {};
      put(result.items[item.key] ?? {}, field, message);
    } else {
      const field = generalField.exec(problem)?.[1] ?? "other";
      put(
        result.general,
        field,
        field === "other" ? tidy(problem) : tidy(problem.slice(field.length).replace(/^:\s*/, "")),
      );
    }
  }
  result.count = countOf(result);
  return result;
}

/** @param {Problems} problems */
function countOf(problems) {
  const lists = [problems.general, ...Object.values(problems.items)];
  return lists.reduce((sum, group) => sum + Object.values(group).reduce((n, list) => n + list.length, 0), 0);
}

/**
 * Problems with an item's environment variable rows.
 * @param {import("./config-doc.js").EnvRow[]} rows
 * @returns {string[]}
 */
export function envProblems(rows) {
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const { name: raw, value } of rows) {
    const name = raw.trim();
    if (!name) {
      if (value) out.push("Enter a name for each variable that has a value.");
      continue;
    }
    if (!ENV_NAME_RE.test(name)) out.push(`“${name}” is not a valid variable name. Use letters, digits and “_”.`);
    if (seen.has(name)) out.push(`“${name}” is listed more than once.`);
    seen.add(name);
  }
  return [...new Set(out)];
}

/**
 * The local problems merged into `problems` (which it returns): each item's environment rows and arguments,
 * and the keybindings of the document as it is now, in place of what the server said about an earlier one.
 * @param {Problems} problems
 * @param {import("./config-doc.js").Doc} doc
 */
export function withLocalProblems(problems, doc, argumentErrors = new Map()) {
  for (const item of doc.items) {
    for (const message of envProblems(item.env)) {
      problems.items[item.key] ??= {};
      put(problems.items[item.key] ?? {}, "env", message);
    }
    const argumentError = item.command === null ? "" : (argumentErrors.get(item.key) ?? "");
    if (argumentError) {
      problems.items[item.key] ??= {};
      put(problems.items[item.key] ?? {}, "arguments", argumentError);
    }
  }
  delete problems.general.keybindings;
  for (const { message } of resolveKeybindings(doc.keybindings).problems) put(problems.general, "keybindings", message);
  problems.count = countOf(problems);
  return problems;
}

/**
 * Where "N problems" should take the operator: the first item (in list order) that has one, else General.
 * @param {Problems} problems
 * @param {import("./config-doc.js").Doc} doc
 * @returns {string | null}  an item key, "general", or null
 */
export function firstProblemTarget(problems, doc) {
  const item = doc.items.find((i) => Object.keys(problems.items[i.key] ?? {}).length > 0);
  if (item) return item.key;
  return Object.keys(problems.general).length > 0 ? "general" : null;
}
