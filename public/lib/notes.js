// Scratch notes: the names a note file may have and the rule for the configured folder. Shared by
// the page and the server (notes.mjs), so what the page makes is exactly what the server accepts.

/** Used when the config has no `notesDir`; relative values are under the workspace root. */
export const DEFAULT_NOTES_DIR = "notes/scratch";

// The whole allowlist: a local timestamp and an optional number. No separators, so no traversal.
const NOTE_NAME = /^\d{4}-(\d{2}-\d{2})-(\d{2})(\d{2})\d{2}(?:-(\d+))?\.md$/;

/** @param {unknown} name @returns {name is string} */
export const isNoteName = (name) => typeof name === "string" && NOTE_NAME.test(name);

/** The name of a note made at `at`, numbered while `taken` has it. @param {Date} at @param {Set<string>} taken */
export function newNoteName(at, taken) {
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  const stem = `${day}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;
  let name = `${stem}.md`;
  for (let n = 2; taken.has(name); n++) name = `${stem}-${n}.md`;
  return name;
}

/** The tab and pane label: "Note 12-08 09:15". @param {string} name */
export function noteLabel(name) {
  const found = NOTE_NAME.exec(name);
  if (!found) return name;
  const [, day, hour, minute, number] = found;
  return `Note ${day} ${hour}:${minute}${number ? ` (${number})` : ""}`;
}

/** What is wrong with a `notesDir` value as written; absent is fine. @param {unknown} value @returns {string[]} */
export function notesDirProblems(value) {
  if (value === undefined) return [];
  if (typeof value !== "string" || !value.trim()) return ["notesDir must be a folder path"];
  return value.includes("\u0000") ? ["notesDir contains a NUL character"] : [];
}
