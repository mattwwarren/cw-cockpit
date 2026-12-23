// The generated texts: public/lib/shortcut-ids.js and the id list in config.schema.json. Pure, so the drift
// test can compare them with the committed files.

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

const SCHEMA_ID_LIST = /("keybindings": \{[\s\S]*?"propertyNames": \{\s*"enum": \[)[^\]]*(\])/;

/**
 * config.schema.json with the ids its `keybindings` block allows. Only that list is replaced, so the
 * rest of the hand-written file keeps its formatting.
 * @param {string} schemaText
 * @param {string[]} ids  in registry order
 * @returns {string}
 */
export function renderSchemaIds(schemaText, ids) {
  if (!SCHEMA_ID_LIST.test(schemaText)) {
    throw new Error("config.schema.json has no keybindings.propertyNames.enum list to write the shortcut ids into");
  }
  const list = ids.map((id) => `          ${JSON.stringify(id)}`).join(",\n");
  return schemaText.replace(SCHEMA_ID_LIST, (_match, open, close) => `${open}\n${list}\n        ${close}`);
}
