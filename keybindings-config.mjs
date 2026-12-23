// Reads the `keybindings` block of the launcher config file. The rules are the shared ones
// (public/lib/keybindings.js). Read on its own, so a bad binding only falls back to its default (and is
// reported as a warning): the launchers are untouched.

import { readFile, stat } from "node:fs/promises";
import { MAX_CONFIG_BYTES } from "./config-editor.mjs";
import { keysById, resolveKeybindings } from "./public/lib/keybindings.js";
import { withAppKeys } from "./public/lib/shortcuts.js";

/** @typedef {import("./public/lib/shortcuts.js").Shortcut} Shortcut */

/**
 * The effective shortcuts for the config file, and what is wrong with its block as written. A missing,
 * oversized or unreadable file gives the defaults and no problems (the launcher config reports it).
 * @param {string} configPath
 * @returns {Promise<{ shortcuts: Shortcut[], problems: string[] }>}
 */
export async function readKeybindings(configPath) {
  /** @type {unknown} */
  let block;
  try {
    if ((await stat(configPath)).size > MAX_CONFIG_BYTES) throw new Error("too large");
    block = JSON.parse(await readFile(configPath, "utf8")).keybindings;
  } catch {
    // no usable file: no overrides
  }
  const { shortcuts, problems } = resolveKeybindings(block);
  return { shortcuts, problems: problems.map((p) => p.message) };
}

/**
 * The shortcuts as they act right now: app-scope keys from the config file, main-scope keys from the
 * registry (withAppKeys says why). The page builds the same table from `effectiveBindings`.
 * @param {string} configPath
 */
export async function readLiveShortcuts(configPath) {
  return withAppKeys(keysById((await readKeybindings(configPath)).shortcuts));
}
