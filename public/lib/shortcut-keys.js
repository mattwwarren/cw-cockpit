// Accelerator parsing, keyboard-event normalisation and the protected terminal keys: the pure
// machinery under the registry in shortcuts.js (which re-exports what callers use). Imports nothing.

/**
 * @typedef {"linux" | "mac"} Platform
 * @typedef {{key: string, code?: string, ctrlKey: boolean, shiftKey: boolean, altKey: boolean, metaKey: boolean}} KeyInput
 * @typedef {{ctrl: boolean, shift: boolean, alt: boolean, meta: boolean, key: string}} Parsed
 * @typedef {{keys: {linux: string, mac: string}, alternates?: {linux?: string[], mac?: string[]}}} Bindable
 */

/**
 * Maps a platform name from either side (process.platform, navigator.platform) to a registry column.
 * @param {string} platform
 * @returns {Platform}
 */
export function platformKeys(platform) {
  return /mac|darwin/i.test(platform) ? "mac" : "linux";
}

/**
 * @param {string} accelerator
 * @returns {Parsed | null}  null for an unbound ("") accelerator
 */
export function parseAccelerator(accelerator) {
  if (!accelerator) return null;
  const parts = accelerator.split("+");
  const raw = /** @type {string} */ (parts.pop());
  /** @type {Parsed} */
  const parsed = { ctrl: false, shift: false, alt: false, meta: false, key: normalizeKey(raw) };
  for (const part of parts) {
    const mod = part.toLowerCase();
    if (mod === "control" || mod === "ctrl") parsed.ctrl = true;
    else if (mod === "shift") parsed.shift = true;
    else if (mod === "alt" || mod === "option") parsed.alt = true;
    else if (mod === "command" || mod === "cmd" || mod === "meta" || mod === "super") parsed.meta = true;
    else throw new Error(`unknown modifier ${JSON.stringify(part)} in ${accelerator}`);
  }
  return parsed;
}

/** @type {Record<string, string>} */
const KEY_ALIASES = { esc: "escape", pgup: "pageup", pgdn: "pagedown", return: "enter", left: "arrowleft", plus: "+" };
for (const dir of ["up", "down", "right"]) KEY_ALIASES[dir] = `arrow${dir}`;

/** @param {string} key */
export function normalizeKey(key) {
  const lower = key.toLowerCase();
  return KEY_ALIASES[lower] ?? lower;
}

// Shifted punctuation reports a different `key` ("<" for Shift+,), so read the physical key.
/** @type {Record<string, string>} */
const SHIFTED_PUNCTUATION = { Comma: ",", Period: ".", Equal: "=", Minus: "-", Slash: "/", Semicolon: ";" };

/**
 * The accelerator-style key name of a keyboard event.
 * @param {KeyInput} event
 */
export function eventKey(event) {
  const { key, code = "" } = event;
  if (Array.from(key).length !== 1) return normalizeKey(key);
  if (/^[a-z0-9]$/i.test(key)) return key.toLowerCase();
  // A non-Latin layout (Ctrl+Q reports "й"): the physical letter key still names the shortcut.
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter && key.charCodeAt(0) > 126) return /** @type {string} */ (letter[1]).toLowerCase();
  if (event.shiftKey && SHIFTED_PUNCTUATION[code]) return SHIFTED_PUNCTUATION[code];
  return key;
}

/**
 * Every accelerator a shortcut answers to on a platform: the primary first, then alternates.
 * @param {Bindable} shortcut
 * @param {Platform} column
 * @returns {string[]}
 */
export function bindingsOf(shortcut, column) {
  return [shortcut.keys[column], ...(shortcut.alternates?.[column] ?? [])].filter(Boolean);
}

/**
 * Keys that terminals and readline use, so the app never binds them. Each rule describes one
 * protected family and tests a parsed accelerator.
 * @type {{rule: string, matches: (p: Parsed) => boolean}[]}
 */
export const PROTECTED_TERMINAL_KEYS = [
  {
    rule: "Ctrl+letter without Shift/Alt/Meta (Ctrl+Q is the one exception)",
    matches: (p) => p.ctrl && !p.shift && !p.alt && !p.meta && /^[a-z]$/.test(p.key) && p.key !== "q",
  },
  {
    rule: "Ctrl+[ Ctrl+] Ctrl+\\",
    matches: (p) => p.ctrl && !p.shift && !p.alt && !p.meta && "[]\\".includes(p.key),
  },
  { rule: "Alt+key without Ctrl/Meta (readline Meta bindings)", matches: (p) => p.alt && !p.ctrl && !p.meta },
  {
    rule: "bare Esc, Tab, arrows, Home, End, PgUp, PgDn",
    matches: (p) =>
      !p.ctrl &&
      !p.alt &&
      !p.meta &&
      [
        "escape",
        "tab",
        "arrowup",
        "arrowdown",
        "arrowleft",
        "arrowright",
        "home",
        "end",
        "pageup",
        "pagedown",
      ].includes(p.key),
  },
  { rule: "F-keys except F11", matches: (p) => /^f([1-9]|1\d|2[0-4])$/.test(p.key) && p.key !== "f11" },
];

/**
 * True when any of the shortcut's bindings (primary or alternate, either platform) shadows a
 * protected terminal key.
 * @param {Bindable} shortcut
 */
export function violatesProtectedKeys(shortcut) {
  return /** @type {Platform[]} */ (["linux", "mac"]).some((column) =>
    bindingsOf(shortcut, column).some((accelerator) => {
      const parsed = /** @type {Parsed} */ (parseAccelerator(accelerator));
      return PROTECTED_TERMINAL_KEYS.some((protectedKey) => protectedKey.matches(parsed));
    }),
  );
}
