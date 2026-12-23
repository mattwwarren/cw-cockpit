// Changes to the config's `keybindings` block, one platform of one shortcut at a time. Pure: each function
// returns a new block. The block may be hand-written, so it and its entries can have any shape; a change
// keeps the other platform's binding and drops what the rules (keybindings.js) could never accept.
import { isObject } from "./values.js";

/** @typedef {import("./shortcut-keys.js").Platform} Platform */

/** @type {readonly string[]} */
const PLATFORMS = ["linux", "mac"];
const otherPlatform = (/** @type {Platform} */ platform) => (platform === "linux" ? "mac" : "linux");

/** @param {unknown} block @returns {Record<string, unknown>} */
const entriesOf = (block) => (isObject(block) ? block : {});

/** An entry's known platforms, in the order they were written. @param {unknown} entry @returns {Record<string, unknown>} */
const platformsOf = (entry) =>
  isObject(entry) ? Object.fromEntries(Object.entries(entry).filter(([name]) => PLATFORMS.includes(name))) : {};

/**
 * Gives the shortcut this key on this platform; "" unbinds it there.
 * @param {unknown} block @param {string} id @param {Platform} platform @param {string} value
 */
export function setBinding(block, id, platform, value) {
  const entries = entriesOf(block);
  // null unbinds both platforms: only this one changes, so the other has to say so itself.
  const kept = entries[id] === null ? { linux: "", mac: "" } : platformsOf(entries[id]);
  return { ...entries, [id]: { ...kept, [platform]: value } };
}

/** Without one shortcut's entry. @param {unknown} block @param {string} id */
export const removeEntry = (block, id) =>
  Object.fromEntries(Object.entries(entriesOf(block)).filter(([name]) => name !== id));

/**
 * Back to the default on this platform. An entry with nothing left in it goes away.
 * @param {unknown} block @param {string} id @param {Platform} platform
 */
export function resetBinding(block, id, platform) {
  const entries = entriesOf(block);
  const kept = entries[id] === null ? { [otherPlatform(platform)]: "" } : platformsOf(entries[id]);
  delete kept[platform];
  return Object.keys(kept).length ? { ...entries, [id]: kept } : removeEntry(entries, id);
}

/**
 * Whether resetBinding has anything to remove: this platform's key, both keys (null), or a part of the
 * entry no platform reads.
 * @param {unknown} block @param {string} id @param {Platform} platform
 */
export function canReset(block, id, platform) {
  const entry = entriesOf(block)[id];
  if (entry === undefined) return false;
  if (!isObject(entry)) return true;
  return Object.keys(entry).some((name) => name === platform || !PLATFORMS.includes(name));
}
