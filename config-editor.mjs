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
import { constants, readFileSync } from "node:fs";
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { parseArtOrigin } from "./board-art-transport.mjs";
import { envOverrides } from "./env-overrides.mjs";
import { errCode, errMessage, isJsonObject } from "./errors.mjs";
import { CONFIG_KEYS, DEFAULT_LAUNCHERS, normalizeConfig } from "./launcher.mjs";
import { appearanceProblems } from "./public/lib/appearance.js";
import { settingFields, settingProblems } from "./public/lib/config-schema.js";
import { keysById, resolveKeybindings } from "./public/lib/keybindings.js";
import { lanProblems } from "./public/lib/lan.js";
import { notesDirProblems } from "./public/lib/notes.js";

export const MAX_CONFIG_BYTES = 64 * 1024;
/** @type {Record<string, unknown>} */
export const CONFIG_SCHEMA = JSON.parse(readFileSync(new URL("./config.schema.json", import.meta.url), "utf8"));
const SETTING_FIELDS = settingFields(CONFIG_SCHEMA);
// The General settings come from the schema; normalizeConfig reads only root, default and launchers.
const TOP_LEVEL_KEYS = [
  ...new Set([
    ...CONFIG_KEYS.top,
    ...Object.keys(isJsonObject(CONFIG_SCHEMA.properties) ? CONFIG_SCHEMA.properties : {}),
  ]),
];
// Settings with a validator of their own, below, because their rules are more than the schema's
// (root and the default launcher by normalizeConfig). Every other setting is checked from the schema.
export const VALIDATED_ELSEWHERE = new Set(["root", "notesDir", "artServerUrl", "appearance", "lan"]);
const LAUNCHER_KEYS = CONFIG_KEYS.launcher;

/**
 * @typedef {object} ConfigSummary
 * @property {string} root
 * @property {string} default
 * @property {{ id: string, label: string }[]} launchers
 * @property {{ id: string, label: string }[]} [servers]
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
  if (parsed.artServerUrl !== undefined && !parseArtOrigin(parsed.artServerUrl))
    problems.push("artServerUrl: Use only HTTP or HTTPS, a host and an optional port.");
  problems.push(
    ...appearanceProblems(parsed.appearance),
    ...notesDirProblems(parsed.notesDir),
    ...lanProblems(parsed.lan),
  );
  problems.push(...resolveKeybindings(parsed.keybindings).problems.map((p) => p.message));
  problems.push(...settingProblems(parsed, SETTING_FIELDS, VALIDATED_ELSEWHERE));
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
 * The keys each shortcut has with this config text's overrides applied. Text that is not a config gives
 * the defaults; what is wrong with it is the validator's to say.
 * @param {string} text
 * @returns {Record<string, import("./public/lib/shortcuts.js").Keys>}
 */
function effectiveBindings(text) {
  /** @type {unknown} */
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    // not JSON: no overrides
  }
  const { shortcuts } = resolveKeybindings(isJsonObject(config) ? config.keybindings : undefined);
  return keysById(shortcuts);
}

/**
 * What the editor shows: the file as it is, or the default template when there is no file yet.
 * @param {string} path
 * `overrides` names the settings an environment variable is overriding right now (the schema's `x-env`),
 * so the editor can say that the saved value is not the one in use. `effectiveBindings` is each shortcut's
 * keys in effect, for a schema that has `keybindings`.
 * @param {{ defaultText?: string, schema?: Record<string, unknown>, env?: Record<string, string | undefined> }} [opts]
 * @returns {Promise<{ path: string, exists: boolean, text: string, defaultText: string, schema: Record<string, unknown>, overrides: Record<string, import("./env-overrides.mjs").EnvOverride>, effectiveBindings?: Record<string, import("./public/lib/shortcuts.js").Keys>, tooLarge?: boolean }>}
 */
export async function readEditorState(
  path,
  { defaultText = defaultConfigText(), schema = CONFIG_SCHEMA, env = process.env } = {},
) {
  const overrides = envOverrides(settingFields(schema), env);
  const hasKeybindings = isJsonObject(schema.properties) && "keybindings" in schema.properties;
  /** @param {string} text */
  const contents = (text) => ({
    path,
    text,
    defaultText,
    schema,
    overrides,
    ...(hasKeybindings ? { effectiveBindings: effectiveBindings(text) } : {}),
  });
  try {
    if ((await stat(path)).size > MAX_CONFIG_BYTES) return { ...contents(defaultText), exists: true, tooLarge: true };
    return { ...contents(await readFile(path, "utf8")), exists: true };
  } catch (err) {
    if (errCode(err) === "ENOENT") return { ...contents(defaultText), exists: false };
    throw err;
  }
}

/**
 * Copy `src` to `dest` as a private (0600) file, never writing THROUGH a symlink planted at
 * `dest` and never inheriting a looser mode from an older file there. The copy is made under a
 * temporary name and moved into place, so an interrupted or out-of-space copy can never leave a
 * truncated file at `dest`.
 * @param {string} src
 * @param {string} dest
 * @param {{ onlyIfMissing: boolean }} opts
 */
async function copyPrivate(src, dest, { onlyIfMissing }) {
  const existing = await lstat(dest).catch((err) => {
    if (errCode(err) === "ENOENT") return null;
    throw err;
  });
  // A symlink at a backup path is never ours: replace it (unlink removes the link itself, never
  // its target), including a dangling one that would otherwise block the backup forever.
  if (existing?.isSymbolicLink()) await unlink(dest);
  else if (existing && onlyIfMissing) return; // keep the one we already have

  const tmp = `${dest}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await copyFile(src, tmp, constants.COPYFILE_EXCL);
    await chmod(tmp, 0o600);
    if (onlyIfMissing) {
      try {
        await link(tmp, dest); // atomic, and fails with EEXIST instead of replacing
      } catch (err) {
        if (errCode(err) !== "EEXIST") throw err;
      }
    } else {
      await rename(tmp, dest);
    }
  } finally {
    await unlink(tmp).catch(() => {});
  }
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
 * file stale, a silent fork that still reports success. A DANGLING link (its target does not
 * exist yet) is followed by hand, so the target gets created and the link survives.
 * @param {string} path
 */
async function writeTarget(path) {
  try {
    return await realpath(path);
  } catch (err) {
    if (errCode(err) !== "ENOENT") throw err;
  }
  let current = path;
  for (let hops = 0; hops < 40; hops++) {
    const info = await lstat(current).catch(() => null);
    if (!info?.isSymbolicLink()) return current;
    current = resolve(dirname(current), await readlink(current));
  }
  throw new Error(`${path} is a symlink loop`);
}

/**
 * Validate, then write atomically: a temp file in the same directory renamed over the
 * target, so a crash never leaves half a config. Backs up the previous file (`.bak`, plus a
 * one-time `.orig`), all 0600. Nothing is written when validation fails.
 * @param {string} path
 * @param {unknown} text
 * @param {SaveOptions} [opts]
 * @returns {Promise<{ saved: boolean, validation: ConfigValidation }>}
 */
export function saveConfigText(path, text, opts = {}) {
  return inSaveQueue(() => saveNow(path, text, opts));
}

/**
 * `guard` sees the valid text before anything is touched and refuses the save by throwing; `beforeWrite`
 * then runs just before the file changes. Both run in the save's turn, so nothing saves in between.
 * @typedef {{ home?: string, validate?: typeof validateConfigText, guard?: (text: string) => Promise<void>,
 *   beforeWrite?: () => Promise<void> }} SaveOptions
 */

/** @type {Promise<unknown>} */
let saveQueue = Promise.resolve();

/**
 * One write at a time: two overlapping ones would race on the backup files and the rename.
 * @template T @param {() => Promise<T>} write @returns {Promise<T>}
 */
function inSaveQueue(write) {
  const run = saveQueue.then(write);
  saveQueue = run.catch(() => {});
  return run;
}

/**
 * Changes the saved config without the editor, in the same queue and with the same backups as a save. It
 * asks only that the file holds a JSON object, so a problem elsewhere in it does not stand in the way.
 * A missing file has nothing to change.
 * @param {string} path
 * @param {(config: Record<string, unknown>) => Record<string, unknown> | null} edit  null: leave the file alone
 * @returns {Promise<void>}
 */
export function rewriteConfigText(path, edit) {
  return inSaveQueue(async () => {
    const text = await readFile(path, "utf8").catch((err) => {
      if (errCode(err) === "ENOENT") return null;
      throw err;
    });
    if (text === null) return;
    /** @type {unknown} */
    let config;
    try {
      config = JSON.parse(text);
    } catch {
      // The parser's message quotes the file, which may hold secrets: the refusal below does not.
    }
    if (!isJsonObject(config)) throw new Error("the config file is not a JSON object");
    const edited = edit(config);
    if (edited) await writeConfig(path, JSON.stringify(edited, null, 2));
  });
}

/**
 * @param {string} path
 * @param {unknown} text
 * @param {SaveOptions} opts
 * @returns {Promise<{ saved: boolean, validation: ConfigValidation }>}
 */
async function saveNow(path, text, opts) {
  const validation = await (opts.validate ?? validateConfigText)(text, opts);
  if (!validation.ok || typeof text !== "string") return { saved: false, validation };
  await opts.guard?.(text);
  await opts.beforeWrite?.();
  await writeConfig(path, text);
  return { saved: true, validation };
}

/** Backs up, then writes. @param {string} path @param {string} text */
async function writeConfig(path, text) {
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
}

/**
 * Read once at startup. An explicit empty or invalid override disables downloads.
 * @param {string} path
 * @param {string | undefined} override
 */
export async function readArtServerUrl(path, override) {
  if (override !== undefined) return parseArtOrigin(override) ?? undefined;
  try {
    const { text } = await readEditorState(path, { defaultText: "{}" });
    const config = JSON.parse(text);
    return isJsonObject(config) ? (parseArtOrigin(config.artServerUrl) ?? undefined) : undefined;
  } catch {
    return undefined;
  }
}
