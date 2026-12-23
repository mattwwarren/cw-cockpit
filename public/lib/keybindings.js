// Effective keybindings: SHORTCUTS plus the operator's overrides (the config's `keybindings` block).
// The one rule book for what an override may be. Pure, and it never throws on bad input: a refused
// override falls back to that platform's default and is described in `problems`.

import { bindingsOf, PROTECTED_TERMINAL_KEYS, parseAccelerator, violatesProtectedKeys } from "./shortcut-keys.js";
import { SHORTCUTS } from "./shortcuts.js";
import { isObject } from "./values.js";

/**
 * @typedef {import("./shortcut-keys.js").Parsed} Parsed
 * @typedef {import("./shortcut-keys.js").Platform} Platform
 * @typedef {import("./shortcuts.js").Shortcut} Shortcut
 * @typedef {"not_an_object"|"unknown_id"|"invalid_entry"|"unknown_platform"|"not_a_string"
 *   |"invalid_accelerator"|"protected_key"|"missing_modifier"|"duplicate_key"} ProblemCode
 * @typedef {{
 *   id: string | null,
 *   platform: Platform | null,
 *   code: ProblemCode,
 *   value: unknown,
 *   other: string | null,         // duplicate_key only: the id that has the key
 *   message: string,              // "<path>: <what is wrong>"
 * }} KeybindingProblem
 * @typedef {{code: "invalid_accelerator"|"protected_key"|"missing_modifier", reason: string}} AcceleratorProblem
 * @typedef {{written: string, canonical: string}} Binding  as the operator wrote it, and in the registry's spelling
 * @typedef {{linux?: Binding, mac?: Binding}} Override     an absent platform keeps its default
 */

/** @type {readonly Platform[]} */
const PLATFORMS = ["linux", "mac"];

// Every key an override may name: parsed key -> the registry's spelling. Closed on purpose: a key
// missing here (Space, "<", numpad and media keys) parses but would never match a keyboard event.
/** @type {Map<string, string>} */
const KEY_NAMES = new Map([
  ...[..."abcdefghijklmnopqrstuvwxyz"].map((c) => /** @type {[string, string]} */ ([c, c.toUpperCase()])),
  ...[..."0123456789,.=-/;'`[]\\"].map((c) => /** @type {[string, string]} */ ([c, c])),
  ...Array.from({ length: 24 }, (_, i) => /** @type {[string, string]} */ ([`f${i + 1}`, `F${i + 1}`])),
  ["+", "Plus"],
  ["tab", "Tab"],
  ["enter", "Enter"],
  ["escape", "Escape"],
  ["backspace", "Backspace"],
  ["delete", "Delete"],
  ["insert", "Insert"],
  ["home", "Home"],
  ["end", "End"],
  ["pageup", "PageUp"],
  ["pagedown", "PageDown"],
  ["arrowup", "Up"],
  ["arrowdown", "Down"],
  ["arrowleft", "Left"],
  ["arrowright", "Right"],
]);

// Shift changes what these keys report: the chord never matches, or (main-row +) runs zoom-in instead.
const DEAD_WITH_SHIFT = /^[0-9+'`[\]\\]$/;

/** @param {string} detail @returns {AcceleratorProblem} */
const invalid = (detail) => ({
  code: "invalid_accelerator",
  reason: `is not a valid key combination: ${detail}`,
});

/** @param {string} value @returns {Parsed | null}  null for an unknown modifier */
function tryParse(value) {
  try {
    return parseAccelerator(value);
  } catch {
    return null;
  }
}

/**
 * Why a key combination may not be bound, or null when it may. `reason` reads on from the quoted value.
 * @param {string} value
 * @returns {AcceleratorProblem | null}
 */
export function acceleratorProblem(value) {
  const parts = value.split("+");
  if (parts.includes("")) return invalid('write modifiers and one key joined by "+" (the + key is "Plus")');
  const parsed = tryParse(value);
  if (!parsed) return invalid("unknown modifier");
  const modifiers = [parsed.ctrl, parsed.meta, parsed.alt, parsed.shift].filter(Boolean).length;
  if (parts.length - 1 !== modifiers) return invalid("a modifier is repeated");
  if (!KEY_NAMES.has(parsed.key)) return invalid("unsupported key");
  if (parsed.shift && DEAD_WITH_SHIFT.test(parsed.key)) {
    return invalid("this key cannot be matched together with Shift");
  }
  if (violatesProtectedKeys({ keys: { linux: value, mac: "" } })) {
    const rule = PROTECTED_TERMINAL_KEYS.find((r) => r.matches(parsed))?.rule;
    return { code: "protected_key", reason: `is a protected terminal key (${rule})` };
  }
  if (!parsed.ctrl && !parsed.meta && (parsed.key !== "f11" || parsed.shift)) {
    return {
      code: "missing_modifier",
      reason: "needs Control or Command so that typing still reaches the terminal (only F11 may be bound alone)",
    };
  }
  return null;
}

/**
 * A combination in the registry's spelling: modifiers in a fixed order, then the key.
 * @param {Parsed} parsed
 * @param {Platform} platform
 * @param {string} [unnamed]  what to call a key the registry has no name for (one that may not be bound)
 */
export function formatAccelerator(parsed, platform, unnamed = parsed.key) {
  return [
    parsed.ctrl && "Control",
    parsed.meta && (platform === "mac" ? "Command" : "Super"),
    parsed.alt && "Alt",
    parsed.shift && "Shift",
    KEY_NAMES.get(parsed.key) ?? unnamed,
  ]
    .filter(Boolean)
    .join("+");
}

/** The registry's spelling of a combination acceleratorProblem accepts. @param {string} value @param {Platform} platform */
const canonicalAccelerator = (value, platform) =>
  formatAccelerator(/** @type {Parsed} */ (parseAccelerator(value)), platform);

/**
 * @param {ProblemCode} code
 * @param {{id?: string, platform?: Platform, value: unknown, other?: string}} where
 * @param {string} text
 * @returns {KeybindingProblem}
 */
function problem(code, { id, platform, value, other }, text) {
  const path = ["keybindings", id, platform].filter((part) => part !== undefined).join(".");
  return { id: id ?? null, platform: platform ?? null, code, value, other: other ?? null, message: `${path}: ${text}` };
}

/**
 * One shortcut's entry: the bindings that are well formed, and a problem for everything else in it.
 * @param {string} id
 * @param {unknown} entry
 * @param {KeybindingProblem[]} problems  appended to
 * @returns {Override}
 */
function readEntry(id, entry, problems) {
  const unbound = { written: "", canonical: "" };
  if (entry === null) return { linux: unbound, mac: unbound };
  if (!isObject(entry)) {
    const text = 'must be an object with "linux" and "mac" strings, or null';
    problems.push(problem("invalid_entry", { id, value: entry }, text));
    return {};
  }
  for (const name of Object.keys(entry)) {
    if (PLATFORMS.some((platform) => platform === name)) continue;
    const text = `unknown key ${JSON.stringify(name)} (expected ${PLATFORMS.join(", ")})`;
    problems.push(problem("unknown_platform", { id, value: name }, text));
  }
  /** @type {Override} */
  const override = {};
  for (const platform of PLATFORMS) {
    /** @type {unknown} */
    const value = entry[platform];
    if (value === undefined) continue;
    if (typeof value !== "string") {
      problems.push(problem("not_a_string", { id, platform, value }, "must be a string"));
      continue;
    }
    if (value === "") {
      override[platform] = unbound;
      continue;
    }
    const refused = acceleratorProblem(value);
    if (refused) {
      problems.push(problem(refused.code, { id, platform, value }, `${JSON.stringify(value)} ${refused.reason}`));
    } else override[platform] = { written: value, canonical: canonicalAccelerator(value, platform) };
  }
  return override;
}

/**
 * The shortcut with its override applied; the registry's own object when nothing is overridden.
 * @param {Shortcut} shortcut
 * @param {Override | undefined} override
 * @returns {Shortcut}
 */
function applyOverride(shortcut, override) {
  if (!override?.linux && !override?.mac) return shortcut;
  const keys = { ...shortcut.keys };
  const alternates = { ...shortcut.alternates };
  for (const platform of PLATFORMS) {
    const binding = override[platform];
    if (!binding) continue;
    keys[platform] = binding.canonical;
    delete alternates[platform];
  }
  /** @type {Shortcut} */
  const effective = { ...shortcut, keys, alternates };
  if (Object.keys(alternates).length === 0) delete effective.alternates;
  return effective;
}

/**
 * The other shortcut that answers to a binding on a platform. Compared as parsed chords, not text.
 * @param {Shortcut[]} shortcuts
 * @param {string} id
 * @param {Platform} platform
 * @param {string} accelerator
 */
function otherOwner(shortcuts, id, platform, accelerator) {
  const chord = JSON.stringify(parseAccelerator(accelerator));
  return shortcuts.find(
    (s) => s.id !== id && bindingsOf(s, platform).some((b) => JSON.stringify(parseAccelerator(b)) === chord),
  )?.id;
}

/**
 * The effective shortcuts, in registry order, and what is wrong with the overrides ([] when nothing is).
 * @param {unknown} [overrides]  the `keybindings` block; undefined = none
 * @returns {{shortcuts: Shortcut[], problems: KeybindingProblem[]}}
 */
export function resolveKeybindings(overrides = {}) {
  if (!isObject(overrides)) {
    const text = "must be an object of shortcut id to {linux, mac} or null";
    return { shortcuts: [...SHORTCUTS], problems: [problem("not_an_object", { value: overrides }, text)] };
  }
  /** @type {KeybindingProblem[]} */
  const problems = [];
  // Keyed by registry ids only, so an id such as "__proto__" is just unknown.
  /** @type {Map<string, Override>} */
  const accepted = new Map(SHORTCUTS.map((s) => [s.id, {}]));
  for (const [id, entry] of Object.entries(overrides)) {
    if (entry === undefined) continue;
    if (accepted.has(id)) accepted.set(id, readEntry(id, entry, problems));
    else problems.push(problem("unknown_id", { id, value: entry }, "unknown shortcut id"));
  }

  // Drop every override that collides, all at once so the result does not depend on order. A default
  // that comes back may collide with another override, so look again. Each pass drops at least one
  // override and the defaults do not collide with each other, so this ends.
  for (;;) {
    const shortcuts = SHORTCUTS.map((s) => applyOverride(s, accepted.get(s.id)));
    /** @type {(() => void)[]} */
    const drops = [];
    for (const [id, override] of accepted) {
      for (const platform of PLATFORMS) {
        const binding = override[platform];
        if (!binding) continue;
        const other = otherOwner(shortcuts, id, platform, binding.canonical);
        if (other === undefined) continue;
        const value = binding.written;
        const text = `${JSON.stringify(value)} is already used by "${other}"`;
        problems.push(problem("duplicate_key", { id, platform, value, other }, text));
        drops.push(() => delete override[platform]);
      }
    }
    if (drops.length === 0) return { shortcuts, problems };
    for (const drop of drops) drop();
  }
}

/**
 * Each shortcut's keys by id: the shape the server sends the page and `withAppKeys` takes.
 * @param {Shortcut[]} shortcuts
 * @returns {Record<string, import("./shortcuts.js").Keys>}
 */
export const keysById = (shortcuts) => Object.fromEntries(shortcuts.map((s) => [s.id, s.keys]));

/**
 * Every key of each main-scope shortcut by id: the shape the server sends the page and `withMainKeys` takes.
 * @param {Shortcut[]} shortcuts
 * @returns {Record<string, import("./shortcuts.js").MainBinding>}
 */
export const mainBindingsById = (shortcuts) =>
  Object.fromEntries(
    shortcuts
      .filter((s) => s.scope === "main")
      .map(({ id, keys, alternates }) => [id, alternates ? { keys, alternates } : { keys }]),
  );
