// The settings the server itself reads from config.json at startup (the schema's `x-env` and
// `x-advanced` settings: the cw timings), with each one's environment override. Which settings there
// are comes from config.schema.json, so a new setting there is read here without more code.
import { CONFIG_SCHEMA, readEditorState } from "./config-editor.mjs";
import { resolveSetting } from "./env-overrides.mjs";
import { isJsonObject } from "./errors.mjs";
import { getPath, settingFields } from "./public/lib/config-schema.js";

const FIELDS = settingFields(CONFIG_SCHEMA);

/**
 * The saved config as an object; an absent, unreadable or oversized file is an empty one (the editor
 * is where those are explained, and the defaults are always safe to run with).
 * @param {string} path
 * @returns {Promise<Record<string, unknown>>}
 */
async function readConfigObject(path) {
  try {
    const { text } = await readEditorState(path, { defaultText: "{}" });
    const config = JSON.parse(text);
    return isJsonObject(config) ? config : {};
  } catch {
    return {};
  }
}

/**
 * Every generic setting's effective value and where it came from, by schema path.
 * @param {string} path  the config file
 * @param {Record<string, string | undefined>} [env]
 */
export async function readRuntimeSettings(path, env = process.env) {
  const config = await readConfigObject(path);
  return Object.fromEntries(
    FIELDS.map((field) => [field.path, resolveSetting(field, getPath(config, field.path), env)]),
  );
}

/**
 * A numeric setting's effective value (the schema gives every one a default).
 * @param {Awaited<ReturnType<typeof readRuntimeSettings>>} settings @param {string} path
 */
export function numberSetting(settings, path) {
  const value = settings[path]?.value;
  if (typeof value !== "number") throw new Error(`${path} is not a numeric setting with a default`);
  return value;
}
