// The settings the config editor shows, read from the JSON Schema the server sends (config.schema.json),
// so a setting that is in the schema is in the editor: the form, the saved JSON, the validator and the
// server's own reading all start from the same description. Pure and shared: the editor builds its
// fields with it and the server (config-editor.mjs, runtime-settings.mjs) validates and reads with it.
//
// A schema property is one of: a scalar setting (string, integer, number, boolean, or a string with an
// `enum`) the generic form renders; an object group of those (`appearance`), flattened to dotted paths;
// or something that needs hand-written widgets, which the schema must say so with `x-editor` (a named
// widget, listed in CUSTOM_EDITORS) or `x-editor-collection` (the list of launchers or servers). Anything
// else is `unsupported`, and a test refuses a schema that has one.
//
// Hints the schema may carry (all optional):
//   x-advanced: true         the setting is shown in the collapsed Advanced group (on a group: all of it)
//   x-env: "NAME"            an environment variable that overrides the saved value (see runtime-settings.mjs)
//   x-editor-mono: true      the value is a path, URL or other code: drawn in the code font
//   x-editor-placeholder     text shown in an empty field (the default is shown when there is none)
//   x-editor-hidden: true    the property is not a setting (`$schema`)

import { isObject } from "./values.js";

/**
 * @typedef {{ value: string, label: string }} Option
 * @typedef {{
 *   path: string, group: string | null, key: string, title: string, description: string,
 *   type: "string" | "integer" | "number" | "boolean", options: Option[] | null,
 *   min: number | null, max: number | null, minLength: number | null, pattern: string | null,
 *   def: string | number | boolean | null, advanced: boolean, env: string | null, mono: boolean, placeholder: string,
 * }} SettingField
 * @typedef {{ kind: "field", field: SettingField }
 *   | { kind: "custom", path: string, editor: string }
 *   | { kind: "collection", path: string }
 *   | { kind: "hidden", path: string }
 *   | { kind: "unsupported", path: string }} LayoutEntry
 */

/** The one setting stored apart from the rest: the document's own `root`, written even when blank. */
export const ROOT_PATH = "root";

/** The hand-written widgets a schema may name with `x-editor`, and why each one is not generic. */
export const CUSTOM_EDITORS = {
  "launcher-default": "chooses among the launchers being edited, so it needs the item list",
  "keybindings-table": "one row per shortcut from the registry, not one field per schema property",
  "lan-interface": "chooses among this computer's live interfaces, a name and an address together",
};

const SCALARS = ["string", "integer", "number", "boolean"];

/** @param {unknown} value @returns {value is string | number | boolean} */
const isScalar = (value) => ["string", "number", "boolean"].includes(typeof value);

/** @param {string} value */
const capitalized = (value) => value.charAt(0).toUpperCase() + value.slice(1);

/** @param {Record<string, any>} node @returns {Option[] | null} */
function optionsOf(node) {
  if (node.type === "boolean") {
    return [
      { value: "true", label: "On" },
      { value: "false", label: "Off" },
    ];
  }
  if (!Array.isArray(node.enum) || !node.enum.every((v) => typeof v === "string")) return null;
  return node.enum.map((/** @type {string} */ value) => ({ value, label: capitalized(value) }));
}

/** @param {unknown} value */
const numberOrNull = (value) => (typeof value === "number" ? value : null);

/**
 * @param {string} path @param {string} key @param {Record<string, any>} node @param {boolean} advanced
 * @returns {SettingField | null}
 */
function fieldOf(path, key, node, advanced) {
  const type = node.type;
  if (!SCALARS.includes(type)) return null;
  const parts = path.split(".");
  return {
    path,
    group: parts.length > 1 ? parts.slice(0, -1).join(".") : null,
    key,
    title: typeof node.title === "string" && node.title ? node.title : key,
    description: typeof node.description === "string" ? node.description.trim() : "",
    type,
    options: optionsOf(node),
    min: numberOrNull(node.minimum),
    max: numberOrNull(node.maximum),
    minLength: numberOrNull(node.minLength),
    pattern: typeof node.pattern === "string" ? node.pattern : null,
    def: isScalar(node.default) ? node.default : null,
    advanced: advanced || node["x-advanced"] === true,
    env: typeof node["x-env"] === "string" ? node["x-env"] : null,
    mono: node["x-editor-mono"] === true,
    placeholder:
      typeof node["x-editor-placeholder"] === "string"
        ? node["x-editor-placeholder"]
        : isScalar(node.default) && !optionsOf(node)
          ? String(node.default)
          : "",
  };
}

/**
 * @param {unknown} properties @param {string} prefix @param {boolean} advanced @param {LayoutEntry[]} out
 */
function walk(properties, prefix, advanced, out) {
  if (!isObject(properties)) return;
  for (const [key, node] of Object.entries(properties)) {
    const path = `${prefix}${key}`;
    if (!isObject(node)) out.push({ kind: "unsupported", path });
    else if (node["x-editor-hidden"] === true) out.push({ kind: "hidden", path });
    else if (node["x-editor-collection"] === true) out.push({ kind: "collection", path });
    else if (typeof node["x-editor"] === "string") out.push({ kind: "custom", path, editor: node["x-editor"] });
    else if (node.type === "object" && isObject(node.properties) && node.additionalProperties === false) {
      walk(node.properties, `${path}.`, advanced || node["x-advanced"] === true, out);
    } else {
      const field = fieldOf(path, key, node, advanced);
      out.push(field ? { kind: "field", field } : { kind: "unsupported", path });
    }
  }
}

/**
 * Every property of the schema, in schema order, as what the editor does with it. Anything that is not
 * a schema (the server sent nothing usable) gives an empty layout.
 * @param {unknown} schema
 * @returns {LayoutEntry[]}
 */
export function settingsLayout(schema) {
  /** @type {LayoutEntry[]} */
  const out = [];
  walk(isObject(schema) ? schema.properties : null, "", false, out);
  return out;
}

/** The generic settings, in schema order. @param {unknown} schema @returns {SettingField[]} */
export const settingFields = (schema) =>
  settingsLayout(schema).flatMap((entry) => (entry.kind === "field" ? [entry.field] : []));

// ---- paths in a nested object ----

/** @param {unknown} object @param {string} path @returns {unknown} */
export function getPath(object, path) {
  let node = object;
  for (const part of path.split(".")) {
    if (!isObject(node)) return undefined;
    node = node[part];
  }
  return node;
}

/** @param {Record<string, any>} object @param {string} path @param {unknown} value */
export function setPath(object, path, value) {
  const parts = path.split(".");
  const last = parts.pop() ?? "";
  let node = object;
  for (const part of parts) {
    if (!isObject(node[part])) node[part] = {};
    node = node[part];
  }
  node[last] = value;
}

/** Removes a value and any group object it leaves empty. @param {Record<string, any>} object @param {string} path */
export function deletePath(object, path) {
  const parts = path.split(".");
  const chain = [object];
  for (const part of parts.slice(0, -1)) {
    const next = chain.at(-1)?.[part];
    if (!isObject(next)) return;
    chain.push(next);
  }
  delete chain.at(-1)?.[parts.at(-1) ?? ""];
  for (let i = parts.length - 1; i > 0; i--) {
    const node = chain[i];
    if (node && Object.keys(node).length === 0) delete chain[i - 1]?.[parts[i - 1] ?? ""];
  }
}

// ---- the editor's document: values as typed ----

/** @typedef {{ root: string, settings: Record<string, any>, extras: Record<string, unknown> }} SettingsDoc */

/** The top-level keys the generic settings own (a group's name, a scalar's key). @param {SettingField[]} fields */
export const settingKeys = (fields) => [...new Set(fields.map((f) => f.path.split(".")[0] ?? ""))];

/** The text a field shows. @param {SettingsDoc} doc @param {SettingField} field */
export function settingText(doc, field) {
  const value = field.path === ROOT_PATH ? doc.root : getPath(doc.settings, field.path);
  return value === undefined || value === null ? "" : String(value);
}

/**
 * The value that text stands for, or undefined when it means "not set" (blank, or a select left on its
 * default). A whole number is stored as a number; anything else as the typed text, for the validator to
 * explain on the field.
 * @param {SettingField} field @param {string} text
 */
export function parseSettingText(field, text) {
  const value = text.trim();
  if (!value) return undefined;
  if (field.options) {
    const chosen = field.type === "boolean" ? value === "true" : value;
    return chosen === field.def ? undefined : chosen;
  }
  if (field.type === "integer" && /^-?\d+$/.test(value)) return Number(value);
  if (field.type === "number" && /^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

/**
 * Sets one setting from what was typed. Blank removes the key, so the file only holds what was set.
 * @param {SettingsDoc} doc @param {SettingField} field @param {string} text
 */
export function setSettingText(doc, field, text) {
  if (field.path === ROOT_PATH) {
    doc.root = text;
    return;
  }
  const value = parseSettingText(field, text);
  if (value === undefined) {
    deletePath(doc.settings, field.path);
    return;
  }
  // A value typed into a group replaces one that was not an object (an unsupported extra), as the
  // saved text would: the notice and the file then agree.
  if (field.group) delete doc.extras[field.group.split(".")[0] ?? ""];
  setPath(doc.settings, field.path, value);
}

/**
 * The saved shape of the settings: blank text is a removed key and an emptied group goes with it.
 * @param {Record<string, any>} settings
 * @returns {Record<string, any>}
 */
export function settingsDocument(settings) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const [key, value] of Object.entries(settings)) {
    if (typeof value === "string" && !value.trim()) continue;
    if (isObject(value)) {
      const inner = settingsDocument(value);
      if (Object.keys(inner).length) out[key] = inner;
    } else out[key] = typeof value === "string" ? value.trim() : value;
  }
  return out;
}

/** Group paths: every proper prefix of a field path. @param {SettingField[]} fields */
const groupsOf = (fields) => new Set(fields.map((f) => f.group).filter((g) => g !== null));

/**
 * Dotted paths inside a settings group that no field is for. `custom`: the paths a hand-written widget edits.
 * @param {Record<string, any>} settings @param {SettingField[]} fields @param {string[]} [custom]
 * @returns {string[]}
 */
export function unknownSettingPaths(settings, fields, custom = []) {
  const known = new Set([...fields.map((f) => f.path), ...custom]);
  const groups = groupsOf(fields);
  /** @type {string[]} */
  const out = [];
  /** @param {Record<string, any>} node @param {string} prefix */
  const visit = (node, prefix) => {
    for (const [key, value] of Object.entries(node)) {
      const path = `${prefix}${key}`;
      if (known.has(path)) continue;
      if (groups.has(path) && isObject(value)) visit(value, `${path}.`);
      else out.push(path);
    }
  };
  visit(settings, "");
  return out;
}

/** Drops what `unknownSettingPaths` lists. @param {Record<string, any>} settings @param {SettingField[]} fields @param {string[]} [custom] */
export function removeUnknownSettings(settings, fields, custom = []) {
  for (const path of unknownSettingPaths(settings, fields, custom)) deletePath(settings, path);
}

// ---- validation ----

/** @param {SettingField} field */
function rangeText(field) {
  const noun = field.type === "integer" ? "a whole number" : "a number";
  if (field.min !== null && field.max !== null) return `${noun} from ${field.min} to ${field.max}`;
  if (field.min !== null) return `${noun} of at least ${field.min}`;
  if (field.max !== null) return `${noun} of at most ${field.max}`;
  return noun;
}

/**
 * What is wrong with one saved value, as editor problems (`<path>: <message>`). Absent is fine.
 * @param {SettingField} field @param {unknown} value
 * @returns {string[]}
 */
export function valueProblems(field, value) {
  if (value === undefined) return [];
  const say = (/** @type {string} */ message) => [`${field.path}: ${message}`];
  if (field.options) {
    const allowed = field.options.map((o) => (field.type === "boolean" ? o.value === "true" : o.value));
    return allowed.includes(/** @type {any} */ (value))
      ? []
      : say(`one of ${field.options.map((o) => o.value).join(", ")}`);
  }
  if (field.type === "string") {
    if (typeof value !== "string") return say("must be a string");
    if (field.minLength !== null && value.length < field.minLength) return say("must not be empty");
    if (field.pattern && !new RegExp(field.pattern).test(value)) return say("is not in the expected form");
    return [];
  }
  if (field.type === "boolean") return typeof value === "boolean" ? [] : say("must be true or false");
  if (typeof value !== "number" || !Number.isFinite(value) || (field.type === "integer" && !Number.isInteger(value)))
    return say(rangeText(field));
  if ((field.min !== null && value < field.min) || (field.max !== null && value > field.max))
    return say(rangeText(field));
  return [];
}

/**
 * Problems with the generic settings in a parsed config, except the ones a dedicated validator already
 * covers (`handled`: field paths or group names). Unknown keys inside an unhandled group are problems too.
 * @param {Record<string, unknown>} config @param {SettingField[]} fields @param {ReadonlySet<string>} [handled]
 * @returns {string[]}
 */
export function settingProblems(config, fields, handled = new Set()) {
  const isHandled = (/** @type {string} */ path) =>
    path.split(".").some((_, i, parts) => handled.has(parts.slice(0, i + 1).join(".")));
  /** @type {string[]} */
  const problems = [];
  for (const field of fields) {
    if (!isHandled(field.path)) problems.push(...valueProblems(field, getPath(config, field.path)));
  }
  for (const group of groupsOf(fields)) {
    const value = getPath(config, group);
    if (isHandled(group) || !isObject(value)) continue;
    const expected = fields.filter((f) => f.group === group).map((f) => f.key);
    for (const key of Object.keys(value)) {
      if (!expected.includes(key) && !groupsOf(fields).has(`${group}.${key}`))
        problems.push(`${group}: unknown key "${key}" (expected ${expected.join(", ")})`);
    }
  }
  return problems;
}
