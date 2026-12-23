// Reads the `keybindings` block of the launcher config file. The rules are the shared ones
// (public/lib/keybindings.js). Read on its own, so a bad binding only falls back to its default (and is
// reported as a warning): the launchers are untouched.
//
// Two readings: app-scope shortcuts follow the file; the main process keeps the shortcuts of its first
// read (startupKeybindings) until it restarts, and everything that shows or matches them uses that one.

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

/** The first read of each config file. @type {Map<string, Promise<{ shortcuts: Shortcut[] }>>} */
const startup = new Map();

/**
 * The effective shortcuts as this process first read them: what the main process runs until it restarts.
 * The desktop process and its in-process server share the one read, which logs one warning when it
 * refused anything.
 * @param {string} configPath
 */
export function startupKeybindings(configPath) {
  const known = startup.get(configPath);
  if (known) return known;
  const first = readKeybindings(configPath).then(({ shortcuts, problems }) => {
    if (problems.length > 0)
      console.warn(`cw-cockpit: keybindings not applied, using the defaults: ${problems.join("; ")}`);
    return { shortcuts };
  });
  startup.set(configPath, first);
  return first;
}

/**
 * The shortcuts as they act right now: app-scope keys from the config file, main-scope keys from startup.
 * The page builds the same table from `effectiveBindings` and `mainBindings` (/api/launchers).
 * @param {string} configPath
 */
export async function readLiveShortcuts(configPath) {
  const { shortcuts } = await readKeybindings(configPath);
  return withAppKeys(keysById(shortcuts), (await startupKeybindings(configPath)).shortcuts);
}
