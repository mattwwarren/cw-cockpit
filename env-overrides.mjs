// Environment variables that override a saved setting. The schema names the variable of a setting with
// `x-env` (public/lib/config-schema.js); this module reads those variables the one way for everyone:
// the server resolves a setting with it at startup (runtime-settings.mjs) and tells the config editor
// which settings an environment variable is overriding right now (config-editor.mjs), so the editor can
// mark them. The precedence is the same everywhere: a usable environment value, else a valid saved
// value, else the schema's default.

import { valueProblems } from "./public/lib/config-schema.js";

/** @typedef {import("./public/lib/config-schema.js").SettingField} SettingField */
/** @typedef {string | number | boolean | null} SettingValue */
/** @typedef {{ env: string, value: string }} EnvOverride  what the editor shows: the variable and its text */

/**
 * What an environment value means for a setting. A string setting takes the text as it is (an empty
 * one too: an empty COCKPIT_ART_URL deliberately turns downloads off). A number is clamped into the
 * schema's range, and one that is not a number is ignored. A choice must be one of its options.
 * @param {SettingField} field
 * @param {string | undefined} raw
 * @returns {{ usable: boolean, value: SettingValue }}
 */
export function envValue(field, raw) {
  const unusable = { usable: false, value: null };
  if (raw === undefined) return unusable;
  if (field.options) {
    const option = field.options.find((o) => o.value === raw.trim());
    if (!option) return unusable;
    return { usable: true, value: field.type === "boolean" ? option.value === "true" : option.value };
  }
  if (field.type === "string") return { usable: true, value: raw };
  const number = Number(raw.trim());
  if (!raw.trim() || !Number.isFinite(number)) return unusable;
  const stepped = field.type === "integer" ? Math.round(number) : number;
  const lowest = field.min === null ? stepped : Math.max(field.min, stepped);
  return { usable: true, value: field.max === null ? lowest : Math.min(field.max, lowest) };
}

/**
 * The settings an environment variable is overriding, by schema path.
 * @param {SettingField[]} fields
 * @param {Record<string, string | undefined>} env
 * @returns {Record<string, EnvOverride>}
 */
export function envOverrides(fields, env) {
  /** @type {Record<string, EnvOverride>} */
  const out = {};
  for (const field of fields) {
    const raw = field.env ? env[field.env] : undefined;
    if (field.env && raw !== undefined && envValue(field, raw).usable) out[field.path] = { env: field.env, value: raw };
  }
  return out;
}

/**
 * The value a setting has: the environment's, else the saved one if it is valid, else the default.
 * @param {SettingField} field
 * @param {unknown} saved  the value in the config file, undefined when absent
 * @param {Record<string, string | undefined>} env
 * @returns {{ value: SettingValue, source: "env" | "file" | "default" }}
 */
export function resolveSetting(field, saved, env) {
  const fromEnv = field.env ? envValue(field, env[field.env]) : null;
  if (fromEnv?.usable) return { value: fromEnv.value, source: "env" };
  if (saved !== undefined && valueProblems(field, saved).length === 0)
    return { value: /** @type {SettingValue} */ (saved), source: "file" };
  return { value: field.def, source: "default" };
}
