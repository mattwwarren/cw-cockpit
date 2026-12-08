// Reads and writes scratch note files. The folder comes from the operator's config only and a name
// must match the shared allowlist (public/lib/notes.js), so a request can never choose a path.
// A save states the version it was based on: a file changed elsewhere is a conflict, not an overwrite.

import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { MAX_CONFIG_BYTES } from "./config-editor.mjs";
import { errCode, errMessage, isJsonObject } from "./errors.mjs";
import { expandHome, RequestError } from "./launcher.mjs";
import { DEFAULT_NOTES_DIR, isNoteName, notesDirProblems } from "./public/lib/notes.js";

export const MAX_NOTE_BYTES = 1024 * 1024;

/**
 * @param {unknown} value  the config's `notesDir`; anything unusable gives the default
 * @param {string} root  the workspace root, which relative values are under
 * @param {string} [home]
 */
export function resolveNotesDir(value, root, home = homedir()) {
  const usable = typeof value === "string" && notesDirProblems(value).length === 0;
  return resolve(root, expandHome(usable ? value.trim() : DEFAULT_NOTES_DIR, home));
}

/**
 * The folder configured in the launcher config file. No file means the default; a file that cannot
 * be understood is an error, so notes never move to another folder unasked.
 * @param {string} configPath @param {string} root
 */
export async function readNotesDir(configPath, root) {
  try {
    if ((await stat(configPath)).size > MAX_CONFIG_BYTES) throw new Error("it is too large");
    const raw = JSON.parse(await readFile(configPath, "utf8"));
    const value = isJsonObject(raw) ? raw.notesDir : undefined;
    const [problem] = notesDirProblems(value);
    if (problem) throw new Error(problem);
    return resolveNotesDir(value, root);
  } catch (e) {
    if (errCode(e) === "ENOENT") return resolveNotesDir(undefined, root);
    throw new RequestError(`the notes folder is unknown, the config file cannot be used: ${errMessage(e)}`, 503);
  }
}

/** @param {string} text */
const versionOf = (text) => createHash("sha256").update(text).digest("hex");

/** @param {string} dir @param {unknown} name */
export function notePath(dir, name) {
  if (!isNoteName(name)) throw new RequestError("not a note name");
  return join(dir, name);
}

/** The file's text, or null when there is none. Symlinks are refused. @param {string} path */
async function current(path) {
  try {
    const info = await lstat(path);
    if (!info.isFile()) throw new RequestError("the note is not a regular file");
    if (info.size > MAX_NOTE_BYTES) throw new RequestError("the note is over 1 MB", 413);
    return await readFile(path, "utf8");
  } catch (e) {
    if (errCode(e) === "ENOENT") return null;
    throw e;
  }
}

/**
 * @param {string} dir
 * @param {unknown} name
 * @returns {Promise<{ text: string, version: string }>}  version "" means there is no file yet
 */
export async function readNote(dir, name) {
  const text = await current(notePath(dir, name));
  return text === null ? { text: "", version: "" } : { text, version: versionOf(text) };
}

/**
 * Writes the note whole (temporary file, then rename). Refused with 409 when the file is no longer
 * the `version` the text was based on, unless `force`.
 * @param {string} dir
 * @param {unknown} name
 * @param {{ text: unknown, version: unknown, force?: unknown }} change
 * @returns {Promise<{ version: string }>}
 */
export async function saveNote(dir, name, { text, version, force }) {
  const path = notePath(dir, name);
  if (typeof text !== "string" || typeof version !== "string") throw new RequestError("text and version are required");
  if (Buffer.byteLength(text) > MAX_NOTE_BYTES) throw new RequestError("the note is over 1 MB", 413);
  await mkdir(dir, { recursive: true });
  const before = await current(path);
  const found = before === null ? "" : versionOf(before);
  if (force !== true && found !== version && before !== text)
    throw new RequestError("the file was changed elsewhere", 409);
  const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(temp, text, { mode: 0o600, flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
  return { version: versionOf(text) };
}
