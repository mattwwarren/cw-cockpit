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
import { copyFile, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { errCode, errMessage, isJsonObject } from "./errors.mjs";
import { DEFAULT_LAUNCHERS, normalizeConfig, RequestError } from "./launcher.mjs";

export const MAX_CONFIG_BYTES = 64 * 1024;
const TOP_LEVEL_KEYS = ["root", "default", "launchers"];
const LAUNCHER_KEYS = ["id", "label", "command", "env"];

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
 * Validate, then write atomically: a temp file in the same directory renamed over the
 * target, so a crash never leaves half a config. Keeps one `.bak` of the previous file.
 * Nothing is written when validation fails.
 * @param {string} path
 * @param {unknown} text
 * @param {{ home?: string }} [opts]
 * @returns {Promise<{ saved: boolean, validation: ConfigValidation }>}
 */
export async function saveConfigText(path, text, opts = {}) {
  const validation = await validateConfigText(text, opts);
  if (!validation.ok || typeof text !== "string") return { saved: false, validation };

  await mkdir(dirname(path), { recursive: true });
  try {
    await copyFile(path, `${path}.bak`);
  } catch (err) {
    if (errCode(err) !== "ENOENT") throw err;
  }
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, text.endsWith("\n") ? text : `${text}\n`, { mode: 0o600, flag: "wx" });
    await rename(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
  return { saved: true, validation };
}
