// What the shortcut editor's rows say: a name per shortcut, its keys in the draft, and the problems of the
// draft placed on the rows they are about. The rules are resolveKeybindings' (keybindings.js); this file
// only words them for someone looking at a list of names instead of a JSON file.
import { formatAccelerator, resolveKeybindings } from "./keybindings.js";
import { acceleratorLabel, bindingsOf, parseAccelerator, plainLabel, SHORTCUTS } from "./shortcuts.js";
import { isObject } from "./values.js";

/**
 * @typedef {import("./shortcut-keys.js").Platform} Platform
 * @typedef {import("./shortcuts.js").Shortcut} Shortcut
 * @typedef {import("./keybindings.js").KeybindingProblem} KeybindingProblem
 */

export const PLATFORM_NAMES = { linux: "Linux", mac: "macOS" };
/** @type {import("./shortcuts.js").MenuName[]} */
const MENUS = ["File", "Edit", "View", "Terminal", "Window", "Help"];

/** The shortcut's name in a list, where no two may read the same. @param {Shortcut} shortcut */
export function shortcutName({ id, label }) {
  const tab = /^goto-tab-(\d)$/.exec(id);
  if (tab) return `Go to Tab ${tab[1]}`; // the label of the first one stands for the whole run in Help
  const name = plainLabel(label).replace(/…$/, "");
  return id.endsWith("-alt") ? `${name} (alternate)` : name;
}
/** @param {string} id */
const nameOf = (id) => {
  const shortcut = SHORTCUTS.find((s) => s.id === id);
  return shortcut ? shortcutName(shortcut) : id;
};

/** Every shortcut under its menu; those in no menu are under Window, as in Help. */
export const shortcutGroups = () =>
  MENUS.map((menu) => ({ menu, shortcuts: SHORTCUTS.filter((s) => (s.menu ?? "Window") === menu) }));

/** The value the draft gives a shortcut on a platform; its default when it gives none. @param {unknown} block @param {Shortcut} shortcut @param {Platform} platform @returns {unknown} */
function draftValue(block, shortcut, platform) {
  const entry = isObject(block) ? block[shortcut.id] : undefined;
  if (entry === null) return "";
  const value = isObject(entry) ? entry[platform] : entry;
  return value === undefined ? shortcut.keys[platform] : value; // a null here is refused, and shown as written
}

/** Whether the shortcut has no key in the draft. @param {unknown} block @param {Shortcut} shortcut @param {Platform} platform */
export const isUnbound = (block, shortcut, platform) => draftValue(block, shortcut, platform) === "";

/** The registry's spelling of a hand-written combination, or the text itself when it cannot be read. @param {string} value @param {Platform} platform */
function spelled(value, platform) {
  try {
    const parsed = parseAccelerator(value);
    return parsed ? formatAccelerator(parsed, platform, value.split("+").pop()) : value;
  } catch {
    return value; // an unknown modifier: shown as written, with its problem
  }
}

/**
 * The keys to show for a shortcut: the draft's, even when they are refused, as a label ("Ctrl+Alt+K").
 * @param {unknown} block @param {Shortcut} shortcut @param {Platform} platform
 */
export function bindingText(block, shortcut, platform) {
  const value = draftValue(block, shortcut, platform);
  if (value === "") return "Not bound";
  const entry = isObject(block) ? block[shortcut.id] : undefined;
  if (typeof value !== "string" || typeof entry === "string") return JSON.stringify(value);
  const accelerator = spelled(value, platform);
  return acceleratorLabel({ keys: { linux: accelerator, mac: accelerator } }, platform);
}

const sentence = (/** @type {string} */ text) => text.charAt(0).toUpperCase() + text.slice(1);

/** A problem's text without the path it starts with, naming another shortcut by its name. @param {KeybindingProblem} problem */
function tail({ code, message, value, other }) {
  if (code === "duplicate_key") return `${JSON.stringify(value)} is already used by ${nameOf(other ?? "")}`;
  return message.slice(message.indexOf(": ") + 2);
}

/**
 * The draft's problems by where to show them. A clash is on both rows. A problem of the platform that is
 * not being edited says which platform it is.
 * @param {unknown} block @param {Platform} platform  the one being edited
 * @returns {{ rows: Map<string, string[]>, orphans: { id: string, message: string }[], block: string | null }}
 */
export function rowProblems(block, platform) {
  const { problems } = resolveKeybindings(block);
  /** @type {Map<string, string[]>} */
  const rows = new Map();
  /** @type {{ id: string, message: string }[]} */
  const orphans = [];
  /** @type {string | null} */
  let whole = null;
  /** @param {string} id @param {Platform | null} on @param {string} text */
  const put = (id, on, text) => {
    const prefix = on !== null && on !== platform ? `${PLATFORM_NAMES[on]}: ` : "";
    rows.set(id, [...(rows.get(id) ?? []), prefix + sentence(text)]);
  };
  for (const problem of problems) {
    const { id, code, platform: on, value, other } = problem;
    if (id === null) whole = `The keybindings block ${tail(problem)}`;
    else if (code === "unknown_id") orphans.push({ id, message: `Unknown shortcut id ${JSON.stringify(id)}` });
    else {
      put(id, on, tail(problem));
      const mutual = problems.some((p) => p.id === other && p.other === id && p.platform === on);
      if (other !== null && !mutual) put(other, on, `${nameOf(id)} also uses ${JSON.stringify(value)}`);
    }
  }
  return { rows, orphans, block: whole };
}

/**
 * The app-scope shortcuts whose key in the draft is one the main process still holds, with the name of the
 * shortcut that holds it. Main keeps the keys it started with, so these have no key until a restart
 * (withAppKeys leaves them out of the live table for the same reason).
 * @param {unknown} block
 * @param {Shortcut[]} live  the shortcuts in effect (state.shortcuts): main's keys are the ones it holds
 * @param {Platform} platform
 * @returns {Map<string, string>}
 */
export function heldUntilRestart(block, live, platform) {
  /** @param {string} accelerator */
  const chord = (accelerator) => spelled(accelerator, platform);
  /** @type {Map<string, string>} */
  const holders = new Map();
  for (const s of live) {
    if (s.scope === "main") for (const key of bindingsOf(s, platform)) holders.set(chord(key), shortcutName(s));
  }
  /** @type {Map<string, string>} */
  const held = new Map();
  for (const s of resolveKeybindings(block).shortcuts) {
    const holder = s.scope === "app" ? holders.get(chord(s.keys[platform])) : undefined;
    if (holder) held.set(s.id, holder);
  }
  return held;
}
