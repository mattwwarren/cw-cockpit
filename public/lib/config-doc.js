// The config editor's document model: the editable shape of config.json / servers.json, how it is
// read from and written back to the saved JSON, and the list operations (add, duplicate, remove,
// reorder, rename). Pure: no DOM, no network. Validation stays on the server (config-editor.mjs).

import { APPEARANCE_KEYS } from "./appearance.js";
import { CONFIG_SAVED_EVENT, SERVER_CONFIG_SAVED_EVENT } from "./events.js";
import { ID_MAX_LENGTH } from "./identifiers.js";
import { isObject } from "./values.js";

const DEFAULT_ROOT = "~/workspace";

/**
 * @typedef {{ name: string, value: string }} EnvRow
 * @typedef {{
 *   key: string, id: string, label: string, command: string[] | null, env: EnvRow[], path: string,
 *   idAuto: boolean, extras: Record<string, unknown>,
 * }} Item
 * @typedef {{ root: string, default: string, items: Item[], appearance: Record<string, unknown>, notesDir: string, artServerUrl: string, extras: Record<string, unknown> }} Doc
 *   `appearance`: the launcher config's appearance block as written (lib/appearance.js); empty when absent.
 * @typedef {{ id: string, label: string, menu: string, command: string[], env?: Record<string, string>, path?: string }} Preset
 * @typedef {"launchers" | "servers"} ModeName
 * @typedef {{
 *   collection: string, noun: string, plural: string, title: string, endpoint: string, savedEvent: string,
 *   topKeys: string[], itemKeys: string[], hasDefault: boolean, hasAppearance: boolean, allowShell: boolean, minItems: number,
 *   presets: Preset[],
 * }} Mode
 */

/** @type {Record<ModeName, Mode>} */
export const MODES = {
  launchers: {
    collection: "launchers",
    noun: "launcher",
    plural: "launchers",
    title: "Launchers",
    endpoint: "/api/config",
    savedEvent: CONFIG_SAVED_EVENT,
    topKeys: ["root", "default", "launchers"],
    itemKeys: ["id", "label", "command", "env"],
    hasDefault: true,
    hasAppearance: true,
    allowShell: true,
    minItems: 1,
    presets: [
      {
        id: "claude-worktree",
        label: "Claude (worktree)",
        menu: "Claude in a git worktree",
        command: ["claude", "--worktree"],
      },
      {
        id: "claude-bedrock",
        label: "Claude (Bedrock)",
        menu: "Claude via Amazon Bedrock",
        command: ["claude"],
        env: { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "us-east-1", AWS_PROFILE: "your-profile" },
      },
    ],
  },
  servers: {
    collection: "servers",
    noun: "server command",
    plural: "server commands",
    title: "Server commands",
    endpoint: "/api/server-config",
    savedEvent: SERVER_CONFIG_SAVED_EVENT,
    topKeys: ["$schema", "root", "servers"],
    itemKeys: ["id", "label", "command", "env", "path"],
    hasDefault: false,
    hasAppearance: false,
    allowShell: false,
    minItems: 0,
    presets: [
      { id: "dev-server", label: "Development server", menu: "Development server", command: ["pnpm", "dev"], path: "" },
    ],
  },
};

/** @param {unknown} value @returns {value is Record<string, unknown>} */

let keyCounter = 0;
const newKey = () => `item-${++keyCounter}`;

// ---- ids and names ----

/**
 * An id from a display name: lowercase, anything outside the id alphabet becomes `-`, and the
 * result starts with a letter or digit and fits the length limit.
 * @param {string} name
 * @param {string} fallback  used when nothing usable is left
 * @returns {string}
 */
export function slugifyId(name, fallback) {
  const slug = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, ID_MAX_LENGTH)
    .replace(/-+$/, "");
  return slug || (fallback === "item" ? "item" : slugifyId(fallback, "item"));
}

/**
 * `base`, else `base-2`, `base-3`... until it is not in `taken`; the suffix always fits the limit.
 * @param {string} base
 * @param {Set<string>} taken
 */
export function uniqueId(base, taken) {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, ID_MAX_LENGTH - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** @param {string} base @param {Set<string>} taken  `base`, else `base 2`, `base 3`... */
function uniqueLabel(base, taken) {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

/** @param {Doc} doc @param {string} [exceptKey] */
const takenIds = (doc, exceptKey) => new Set(doc.items.filter((i) => i.key !== exceptKey).map((i) => i.id));

/** The name an item shows in lists and menus: its label, else its id. */
export const displayName = (/** @type {Item} */ item) => item.label || item.id;

// ---- reading and writing the saved JSON ----

/** @param {Preset | null} template @returns {Item} */
function itemFrom(template) {
  return {
    key: newKey(),
    id: template?.id ?? "",
    label: template?.label ?? "",
    command: template ? [...template.command] : [""],
    env: Object.entries(template?.env ?? {}).map(([name, value]) => ({ name, value })),
    path: template?.path ?? "",
    idAuto: false,
    extras: {},
  };
}

/**
 * @param {unknown} value
 * @param {number} index
 * @param {Mode} mode
 * @param {string[]} notes
 * @returns {Item}
 */
function hydrateItem(value, index, mode, notes) {
  const where = `${mode.collection}[${index}]`;
  const item = itemFrom(null);
  if (!isObject(value)) {
    notes.push(`${where} is not an object`);
    return item;
  }
  if (typeof value.id === "string") item.id = value.id;
  else notes.push(`${where}.id`);
  if (typeof value.label === "string") item.label = value.label;
  else if (value.label !== undefined) notes.push(`${where}.label`);
  if (Array.isArray(value.command) && value.command.every((arg) => typeof arg === "string")) {
    item.command = value.command.length ? [...value.command] : [""];
  } else if (value.command === null && mode.allowShell) item.command = null;
  else notes.push(`${where}.command`);
  if (isObject(value.env)) {
    for (const [name, v] of Object.entries(value.env)) {
      if (typeof v === "string") item.env.push({ name, value: v });
      else notes.push(`${where}.env.${name}`);
    }
  } else if (value.env !== undefined) notes.push(`${where}.env`);
  if (typeof value.path === "string") item.path = value.path;
  else if (value.path !== undefined && mode.itemKeys.includes("path")) notes.push(`${where}.path`);
  for (const [k, v] of Object.entries(value)) if (!mode.itemKeys.includes(k)) item.extras[k] = v;
  return item;
}

/**
 * The editable document for a saved JSON value. `notes` lists the parts that did not have the
 * expected shape and were replaced by defaults, so the editor can say so.
 * @param {unknown} raw
 * @param {ModeName} modeName
 * @returns {{ doc: Doc, notes: string[] }}
 */
export function hydrate(raw, modeName) {
  const mode = MODES[modeName];
  /** @type {string[]} */
  const notes = [];
  const source = isObject(raw) ? raw : {};
  if (!isObject(raw)) notes.push("the top level is not an object");
  const list = source[mode.collection];
  if (!Array.isArray(list)) notes.push(mode.collection);
  const items = (Array.isArray(list) ? list : []).map((value, i) => hydrateItem(value, i, mode, notes));
  let root = DEFAULT_ROOT;
  if (typeof source.root === "string") root = source.root;
  else if (source.root !== undefined) notes.push("root");
  /** @type {Record<string, unknown>} */
  let appearance = {};
  if (mode.hasAppearance && isObject(source.appearance)) appearance = { ...source.appearance };
  const artServerUrl = mode.hasDefault && typeof source.artServerUrl === "string" ? source.artServerUrl : "";
  const hasNotes = mode.hasAppearance && typeof source.notesDir === "string";
  const notesDir = hasNotes ? String(source.notesDir) : "";
  let def = items[0]?.id ?? "";
  if (mode.hasDefault) {
    if (typeof source.default === "string") def = source.default;
    else if (source.default !== undefined) notes.push("default");
  }
  /** @type {Record<string, unknown>} */
  const extras = {};
  for (const [k, v] of Object.entries(source)) {
    // An appearance that is not an object stays an extra: unsupported, so the editor offers to remove it.
    if (k === "appearance" && mode.hasAppearance && isObject(v)) continue;
    if (k === "artServerUrl" && mode.hasDefault && typeof v === "string") continue;
    if (k === "notesDir" && hasNotes) continue;
    if (k !== "root" && k !== "default" && k !== mode.collection) extras[k] = v;
  }
  return {
    doc: { root, default: mode.hasDefault ? def : "", items, appearance, notesDir, artServerUrl, extras },
    notes,
  };
}

/** @param {EnvRow[]} rows  rows with a name, in order; a repeated name keeps its last value */
export function envObject(rows) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const { name, value } of rows) if (name.trim()) env[name.trim()] = value;
  return env;
}

/** @param {Item} item @param {Mode} mode */
function itemDocument(item, mode) {
  /** @type {Record<string, unknown>} */
  const out = { id: item.id };
  if (item.label) out.label = item.label;
  if (mode.itemKeys.includes("path") && item.path) out.path = item.path;
  out.command = item.command;
  const env = envObject(item.env);
  if (Object.keys(env).length) out.env = env;
  return Object.assign(out, item.extras);
}

/** The JSON value to save. @param {Doc} doc @param {ModeName} modeName */
export function toDocument(doc, modeName) {
  const mode = MODES[modeName];
  /** @type {Record<string, unknown>} */
  const out = {};
  if (doc.extras.$schema !== undefined) out.$schema = doc.extras.$schema;
  out.root = doc.root;
  if (mode.hasDefault) out.default = doc.default;
  out[mode.collection] = doc.items.map((item) => itemDocument(item, mode));
  if (mode.hasAppearance && Object.keys(doc.appearance).length) out.appearance = { ...doc.appearance };
  if (mode.hasDefault && doc.artServerUrl.trim()) out.artServerUrl = doc.artServerUrl.trim();
  if (doc.notesDir.trim()) out.notesDir = doc.notesDir.trim();
  for (const [k, v] of Object.entries(doc.extras)) if (!(k in out)) out[k] = v;
  return out;
}

/** The text to validate and save. @param {Doc} doc @param {ModeName} modeName */
export const toText = (doc, modeName) => `${JSON.stringify(toDocument(doc, modeName), null, 2)}\n`;

/**
 * Dotted paths of settings this editor has no field for. They are kept (and the server flags them)
 * until the operator removes them, never dropped silently.
 * @param {Doc} doc @param {ModeName} modeName
 */
export function unsupportedPaths(doc, modeName) {
  const mode = MODES[modeName];
  const top = Object.keys(doc.extras).filter((k) => !mode.topKeys.includes(k));
  const items = doc.items.flatMap((item, i) => Object.keys(item.extras).map((k) => `${mode.collection}[${i}].${k}`));
  const appearancePaths = Object.keys(doc.appearance)
    .filter((k) => !APPEARANCE_KEYS.includes(/** @type {any} */ (k)))
    .map((k) => `appearance.${k}`);
  return [...top, ...appearancePaths, ...items];
}

/** Drops the settings `unsupportedPaths` lists. @param {Doc} doc @param {ModeName} modeName */
export function removeUnsupported(doc, modeName) {
  const mode = MODES[modeName];
  for (const k of Object.keys(doc.extras)) if (!mode.topKeys.includes(k)) delete doc.extras[k];
  for (const k of Object.keys(doc.appearance))
    if (!APPEARANCE_KEYS.includes(/** @type {any} */ (k))) delete doc.appearance[k];
  for (const item of doc.items) item.extras = {};
}

// ---- list operations (all mutate `doc`) ----

/**
 * Appends a new item: a blank one, or one made from a preset. Becomes the default when there is none.
 * @param {Doc} doc @param {ModeName} modeName @param {Preset | null} [preset]
 * @returns {Item}
 */
export function addItem(doc, modeName, preset = null) {
  const mode = MODES[modeName];
  const item = itemFrom(preset);
  item.label = uniqueLabel(preset?.label ?? `New ${mode.noun}`, new Set(doc.items.map((i) => i.label)));
  item.idAuto = !preset;
  item.id = uniqueId(slugifyId(preset ? preset.id : item.label, mode.noun), takenIds(doc));
  doc.items.push(item);
  if (mode.hasDefault && !doc.items.some((i) => i !== item && i.id === doc.default)) doc.default = item.id;
  return item;
}

/**
 * Inserts a copy right after the original.
 * @param {Doc} doc @param {string} key @param {ModeName} modeName
 * @returns {Item | null}
 */
export function duplicateItem(doc, key, modeName) {
  const index = doc.items.findIndex((i) => i.key === key);
  const original = doc.items[index];
  if (!original) return null;
  const copy = structuredClone(original);
  copy.key = newKey();
  copy.label = uniqueLabel(`${displayName(original)} copy`, new Set(doc.items.map((i) => i.label)));
  copy.id = uniqueId(slugifyId(copy.label, MODES[modeName].noun), takenIds(doc));
  copy.idAuto = true;
  doc.items.splice(index + 1, 0, copy);
  return copy;
}

/**
 * Removes an item. When it was the default, the first remaining item becomes the default.
 * @param {Doc} doc @param {string} key @param {ModeName} modeName
 * @returns {{ index: number, newDefault: Item | null } | null}
 */
export function removeItem(doc, key, modeName) {
  const index = doc.items.findIndex((i) => i.key === key);
  if (index < 0) return null;
  const [removed] = doc.items.splice(index, 1);
  if (!removed) return null;
  if (!MODES[modeName].hasDefault || doc.default !== removed.id) return { index, newDefault: null };
  const next = doc.items[0] ?? null;
  doc.default = next?.id ?? "";
  return { index, newDefault: next };
}

/**
 * Swaps an item with its neighbour.
 * @param {Doc} doc @param {string} key @param {number} delta
 * @returns {boolean} whether it moved
 */
export function moveItem(doc, key, delta) {
  const from = doc.items.findIndex((i) => i.key === key);
  const to = from + delta;
  const item = doc.items[from];
  if (!item || to < 0 || to >= doc.items.length) return false;
  doc.items.splice(from, 1);
  doc.items.splice(to, 0, item);
  return true;
}

/** Sets an item's id by hand; the default follows when it pointed at the old id. @param {Doc} doc @param {Item} item @param {string} id */
export function setItemId(doc, item, id) {
  if (doc.default === item.id) doc.default = id;
  item.id = id;
  item.idAuto = false;
}

/**
 * Sets an item's name. An id that was derived from the name keeps following it.
 * @param {Doc} doc @param {Item} item @param {string} label @param {ModeName} modeName
 */
export function setItemLabel(doc, item, label, modeName) {
  item.label = label;
  if (!item.idAuto) return;
  const id = uniqueId(slugifyId(label, MODES[modeName].noun), takenIds(doc, item.key));
  if (doc.default === item.id) doc.default = id;
  item.id = id;
}

/**
 * Sets one appearance value (launchers mode). Blank removes it, so the file only ever holds what was
 * set. A whole number is stored as a number; anything else as the typed text, for the validator to
 * explain on its field.
 * @param {Doc} doc @param {import("./appearance.js").AppearanceKey} key @param {string} text
 */
export function setAppearance(doc, key, text) {
  const value = text.trim();
  // A value typed into a field replaces an appearance that was not an object (an unsupported extra),
  // as the saved text would: the notice and the file then agree.
  if (value) delete doc.extras.appearance;
  if (!value) delete doc.appearance[key];
  else doc.appearance[key] = key === "fontSize" && /^\d+$/.test(value) ? Number(value) : value;
}

/** The text an appearance field shows. @param {Doc} doc @param {import("./appearance.js").AppearanceKey} key */
export function appearanceText(doc, key) {
  const value = doc.appearance[key];
  return value === undefined || value === null ? "" : String(value);
}
