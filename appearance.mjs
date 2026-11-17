// The `appearance` block of the launcher config (config.schema.json): the font family for all of the
// app's text and the terminal text size. Read from the file on its own so a bad value here only
// drops that value: the launchers are untouched (launcher.mjs validates them). A family is kept only
// if it is a plain name (letters, digits, space, . _ -), so it can be quoted into CSS safely.

import { readFile } from "node:fs/promises";
import { isJsonObject } from "./errors.mjs";

export const FONT_FAMILY_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
export const FONT_SIZE_MIN = 10;
export const FONT_SIZE_MAX = 28;

/** @typedef {{ fontFamily: string | null, fontSize: number | null }} Appearance */

/** @param {unknown} raw @returns {Appearance} */
export function cleanAppearance(raw) {
  const block = isJsonObject(raw) ? raw : {};
  const { fontFamily, fontSize } = block;
  return {
    fontFamily: typeof fontFamily === "string" && FONT_FAMILY_RE.test(fontFamily.trim()) ? fontFamily.trim() : null,
    fontSize:
      typeof fontSize === "number" &&
      Number.isInteger(fontSize) &&
      fontSize >= FONT_SIZE_MIN &&
      fontSize <= FONT_SIZE_MAX
        ? fontSize
        : null,
  };
}

/** The appearance in the config file; nothing set when the file or the block is missing or unreadable. @param {string} configPath */
export async function readAppearance(configPath) {
  try {
    const raw = JSON.parse(await readFile(configPath, "utf8"));
    return cleanAppearance(isJsonObject(raw) ? raw.appearance : null);
  } catch {
    return cleanAppearance(null);
  }
}

/**
 * What is wrong with an `appearance` block, as editor problems (`appearance.<key>: <message>`).
 * @param {unknown} raw  the block as written (undefined: absent, which is fine)
 * @returns {string[]}
 */
export function appearanceProblems(raw) {
  if (raw === undefined) return [];
  if (!isJsonObject(raw)) return ["appearance: must be an object with fontFamily and fontSize"];
  /** @type {string[]} */
  const problems = [];
  for (const key of Object.keys(raw)) {
    if (key !== "fontFamily" && key !== "fontSize")
      problems.push(`appearance: unknown key "${key}" (expected fontFamily, fontSize)`);
  }
  const { fontFamily, fontSize } = raw;
  if (fontFamily !== undefined && (typeof fontFamily !== "string" || !FONT_FAMILY_RE.test(fontFamily.trim())))
    problems.push("appearance.fontFamily: use the font's plain name: letters, digits, spaces, “.”, “_” and “-”");
  if (
    fontSize !== undefined &&
    (typeof fontSize !== "number" ||
      !Number.isInteger(fontSize) ||
      fontSize < FONT_SIZE_MIN ||
      fontSize > FONT_SIZE_MAX)
  )
    problems.push(`appearance.fontSize: a whole number of pixels from ${FONT_SIZE_MIN} to ${FONT_SIZE_MAX}`);
  return problems;
}
