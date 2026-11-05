// Support for editing the launcher config from the UI: a template for a missing
// file, validation, and an atomic save.
//
// Validation here is deliberately STRICTER than the runtime loader. The loader
// degrades gracefully (a bad preset becomes a warning and a default) so a typo can
// never lock you out; an editor should instead refuse to save a typo. In particular
// it rejects unknown keys, because the loader ignores them, which is exactly how
// `"lauchers": [...]` silently drops every preset.
//
// Editing this file is code execution (it defines the commands the launcher runs),
// so the HTTP layer gates it exactly like launching. The file is written 0600.

import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { errCode, errMessage, isJsonObject } from "./errors.mjs";
import { CONFIG_KEYS, DEFAULT_LAUNCHERS, normalizeConfig, RequestError } from "./launcher.mjs";

export const MAX_CONFIG_BYTES = 64 * 1024;
const TOP_LEVEL_KEYS = CONFIG_KEYS.top;
const LAUNCHER_KEYS = CONFIG_KEYS.launcher;

/**
 * @typedef {object} ConfigSummary
 * @property {string} root
 * @property {string} default
 * @property {{ id: string, label: string }[]} launchers
 */

/**
 * @typedef {object} ConfigValidation
 * @property {boolean} ok
 * @property {string[]} problems  Everything wrong with the text; Save is blocked while any remain.
 * @property {ConfigSummary | null} summary  What the config would resolve to (null when it is not even JSON).
 */

/**
 * The effective default config as editable text: a real template for a machine
 * that has no config file yet.
 * @returns {string}
 */
export function defaultConfigText() {
  const launchers = DEFAULT_LAUNCHERS.map(({ id, label, command }) => ({ id, label, command }));
  return `${JSON.stringify({ root: "~/workspace", default: launchers[0]?.id, launchers }, null, 2)}\n`;
}

/**
 * @param {string} problem
 * @returns {ConfigValidation}
 */
const failed = (problem) => ({ ok: false, problems: [problem], summary: null });

/**
 * @param {unknown} text
 * @param {{ home?: string }} [opts]
 * @returns {Promise<ConfigValidation>}
 */
export async function validateConfigText(text, { home = homedir() } = {}) {
  if (typeof text !== "string") return failed("config text must be a string");
  if (Buffer.byteLength(text) > MAX_CONFIG_BYTES) return failed(`config is larger than ${MAX_CONFIG_BYTES} bytes`);
  if (text.trim() === "") return failed("config is empty");

  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return failed(`invalid JSON: ${errMessage(err)}`);
  }
  if (!isJsonObject(parsed)) return failed("the top level must be a JSON object");

  /** @type {string[]} */
  const problems = [];
  for (const key of Object.keys(parsed)) {
    if (!TOP_LEVEL_KEYS.includes(key)) problems.push(`unknown key "${key}" (expected ${TOP_LEVEL_KEYS.join(", ")})`);
  }
  if (Array.isArray(parsed.launchers)) {
    for (const [i, launcher] of parsed.launchers.entries()) {
      if (!isJsonObject(launcher)) continue; // normalizeConfig reports non-objects
      for (const key of Object.keys(launcher)) {
        if (!LAUNCHER_KEYS.includes(key)) {
          problems.push(`launchers[${i}]: unknown key "${key}" (expected ${LAUNCHER_KEYS.join(", ")})`);
        }
      }
    }
  }

  const cfg = normalizeConfig(parsed, { home });
  problems.push(...cfg.warnings);
  try {
    if (!(await stat(cfg.root)).isDirectory()) problems.push(`root ${cfg.root} is not a directory`);
  } catch {
    problems.push(`root ${cfg.root} does not exist`);
  }

  return {
    ok: problems.length === 0,
    problems,
    summary: {
      root: cfg.root,
      default: cfg.default,
      launchers: cfg.launchers.map(({ id, label }) => ({ id, label })),
    },
  };
}

/**
 * What the editor shows: the file as it is, or the default template when there is no file yet.
 * @param {string} path
 * @returns {Promise<{ path: string, exists: boolean, text: string, defaultText: string }>}
 */
export async function readEditorState(path) {
  const defaultText = defaultConfigText();
  try {
    if ((await stat(path)).size > MAX_CONFIG_BYTES) {
      throw new RequestError(`${path} is larger than ${MAX_CONFIG_BYTES} bytes; edit it by hand`, 413);
    }
    return { path, exists: true, text: await readFile(path, "utf8"), defaultText };
  } catch (err) {
    if (errCode(err) === "ENOENT") return { path, exists: false, text: defaultText, defaultText };
    throw err;
  }
}

/**
 * Copy `src` to `dest` as a private (0600) file without ever writing THROUGH a symlink that
 * someone planted at `dest`, and without inheriting a looser mode from an older file there.
 * @param {string} src
 * @param {string} dest
 * @param {{ onlyIfMissing: boolean }} opts
 */
async function copyPrivate(src, dest, { onlyIfMissing }) {
  if (!onlyIfMissing) {
    await unlink(dest).catch((err) => {
      if (errCode(err) !== "ENOENT") throw err; // unlink removes a symlink itself, never its target
    });
  }
  try {
    await copyFile(src, dest, constants.COPYFILE_EXCL);
  } catch (err) {
    if (onlyIfMissing && errCode(err) === "EEXIST") return; // keep the one we already have
    throw err;
  }
  await chmod(dest, 0o600);
}

/**
 * Back up the file about to be replaced. `.bak` is the previous version (replaced each save);
 * `.orig` is the first version we ever overwrote and is never touched again, so a hand-written
 * config survives any number of in-app edits (two quick saves would otherwise destroy it).
 * @param {string} target
 */
async function backUp(target) {
  try {
    await stat(target);
  } catch (err) {
    if (errCode(err) === "ENOENT") return; // first save: nothing to back up
    throw err;
  }
  await copyPrivate(target, `${target}.orig`, { onlyIfMissing: true });
  await copyPrivate(target, `${target}.bak`, { onlyIfMissing: false });
}

/**
 * Where to write: through a symlinked config (for example one kept in a dotfiles repo) to its
 * real file. Renaming a temp file over the symlink would replace the link and leave the real
 * file stale, a silent fork that still reports success.
 * @param {string} path
 */
async function writeTarget(path) {
  try {
    return await realpath(path);
  } catch (err) {
    if (errCode(err) === "ENOENT") return path;
    throw err;
  }
}

/**
 * Validate, then write atomically: a temp file in the same directory renamed over the
 * target, so a crash never leaves half a config. Backs up the previous file (`.bak`, plus a
 * one-time `.orig`), all 0600. Nothing is written when validation fails.
 * @param {string} path
 * @param {unknown} text
 * @param {{ home?: string }} [opts]
 * @returns {Promise<{ saved: boolean, validation: ConfigValidation }>}
 */
export async function saveConfigText(path, text, opts = {}) {
  const validation = await validateConfigText(text, opts);
  if (!validation.ok || typeof text !== "string") return { saved: false, validation };

  const target = await writeTarget(path);
  await mkdir(dirname(target), { recursive: true });
  await backUp(target);
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, text.endsWith("\n") ? text : `${text}\n`, { mode: 0o600, flag: "wx" });
    await rename(tmp, target);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
  return { saved: true, validation };
}
