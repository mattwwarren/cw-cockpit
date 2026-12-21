// The `appearance` setting of the launcher config (config.schema.json): its keys, its rules, the
// problems the editor shows, and the CSS values the page sets. Pure and shared: the server
// (appearance.mjs) cleans what it serves with it, the editor validates with it, and the page builds
// its custom properties with it, so the three cannot disagree. A test pins the schema to these
// constants.

import { isObject } from "./values.js";

/** @typedef {"fontFamily" | "fontSize" | "theme"} AppearanceKey */
/** @typedef {"system" | "light" | "dark"} Theme */
/** @typedef {{ fontFamily: string | null, fontSize: number | null, theme: Theme }} Appearance */

/** @type {readonly AppearanceKey[]} */
export const APPEARANCE_KEYS = ["fontFamily", "fontSize", "theme"];
// "system" follows the operating system's light/dark preference; the others override it.
/** @type {readonly Theme[]} */
export const THEMES = ["system", "light", "dark"];
export const DEFAULT_THEME = "system";
// A plain font name only (letters, digits, space, . _ -): it is quoted into CSS, so no quote,
// backslash, semicolon or brace can ever reach the stylesheet.
export const FONT_FAMILY_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
export const FONT_SIZE_MIN = 10;
export const FONT_SIZE_MAX = 28;

/** @param {unknown} value @returns {value is string} */
export const isFontFamily = (value) => typeof value === "string" && FONT_FAMILY_RE.test(value);
/** @param {unknown} value @returns {value is number} */
export const isFontSize = (value) =>
  typeof value === "number" && Number.isInteger(value) && value >= FONT_SIZE_MIN && value <= FONT_SIZE_MAX;

/** @param {unknown} value @returns {value is Theme} */
export const isTheme = (value) => typeof value === "string" && THEMES.includes(/** @type {Theme} */ (value));

/** The usable values of a block; anything not usable is null (the default). @param {unknown} raw @returns {Appearance} */
export function cleanAppearance(raw) {
  const block = isObject(raw) ? raw : {};
  return {
    fontFamily: isFontFamily(block.fontFamily) ? block.fontFamily : null,
    fontSize: isFontSize(block.fontSize) ? block.fontSize : null,
    theme: isTheme(block.theme) ? block.theme : DEFAULT_THEME,
  };
}

/**
 * What is wrong with a block as written, as editor problems (`appearance.<key>: <message>`).
 * @param {unknown} raw  undefined: absent, which is fine
 * @returns {string[]}
 */
export function appearanceProblems(raw) {
  if (raw === undefined) return [];
  if (!isObject(raw)) return ["appearance: must be an object with fontFamily, fontSize and theme"];
  /** @type {string[]} */
  const problems = [];
  for (const key of Object.keys(raw)) {
    if (!APPEARANCE_KEYS.includes(/** @type {AppearanceKey} */ (key)))
      problems.push(`appearance: unknown key "${key}" (expected ${APPEARANCE_KEYS.join(", ")})`);
  }
  if (raw.fontFamily !== undefined && !isFontFamily(raw.fontFamily))
    problems.push("appearance.fontFamily: use the font's plain name: letters, digits, spaces, “.”, “_” and “-”");
  if (raw.fontSize !== undefined && !isFontSize(raw.fontSize))
    problems.push(`appearance.fontSize: a whole number of pixels from ${FONT_SIZE_MIN} to ${FONT_SIZE_MAX}`);
  if (raw.theme !== undefined && !isTheme(raw.theme)) problems.push(`appearance.theme: one of ${THEMES.join(", ")}`);
  return problems;
}

/**
 * The --font-mono value for a configured family: that family first, then the token's own stack, so
 * text still draws if the font is not installed. null: the token. A family that is not a plain name
 * is ignored here too, whatever the server sent.
 * @param {string | null | undefined} family
 * @param {string} tokenStack  the token's own value (blank: the family alone, no trailing comma)
 */
export function fontStack(family, tokenStack) {
  if (!isFontFamily(family)) return null;
  const fallback = tokenStack.trim();
  return fallback ? `"${family}", ${fallback}` : `"${family}"`;
}

/** The --font-term value for a configured terminal size, or null for the token. @param {number | null | undefined} size */
export const termSize = (size) => (isFontSize(size) ? `${size}px` : null);
