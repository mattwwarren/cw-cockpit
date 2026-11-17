// Reads the `appearance` block of the launcher config file for /api/launchers. The rules are the
// shared ones (public/lib/appearance.js). Read on its own, so a bad value here only drops that value
// (and is reported as a warning): the launchers are untouched (launcher.mjs validates them).

import { readFile, stat } from "node:fs/promises";
import { MAX_CONFIG_BYTES } from "./config-editor.mjs";
import { isJsonObject } from "./errors.mjs";
import { appearanceProblems, cleanAppearance } from "./public/lib/appearance.js";

/** @typedef {import("./public/lib/appearance.js").Appearance} Appearance */

/**
 * The usable appearance in the config file, and what is wrong with the block as written. A missing,
 * oversized or unreadable file gives the defaults and no problems (the launcher config reports it).
 * @param {string} configPath
 * @returns {Promise<{ appearance: Appearance, problems: string[] }>}
 */
export async function readAppearance(configPath) {
  try {
    if ((await stat(configPath)).size > MAX_CONFIG_BYTES) throw new Error("too large");
    const raw = JSON.parse(await readFile(configPath, "utf8"));
    const block = isJsonObject(raw) ? raw.appearance : undefined;
    return { appearance: cleanAppearance(block), problems: appearanceProblems(block) };
  } catch {
    return { appearance: cleanAppearance(undefined), problems: [] };
  }
}
