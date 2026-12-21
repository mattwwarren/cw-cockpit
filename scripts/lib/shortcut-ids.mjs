// The text of public/lib/shortcut-ids.js. Pure, so the drift test can compare it with the committed file.

/**
 * @param {string[]} ids  in registry order
 * @returns {string}
 */
export function renderShortcutIds(ids) {
  return [
    "// Generated from SHORTCUTS (public/lib/shortcuts.js) by scripts/generate-shortcut-ids.mjs.",
    "// Do not edit: run `node scripts/generate-shortcut-ids.mjs`.",
    "",
    "/** @type {readonly string[]} */",
    "export const SHORTCUT_IDS = Object.freeze([",
    ...ids.map((id) => `  ${JSON.stringify(id)},`),
    "]);",
    "",
  ].join("\n");
}
