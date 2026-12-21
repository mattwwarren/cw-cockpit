// Hint text for the config editor's fields. The server sends its JSON Schema with the config
// (`schema` in the /api/config and /api/server-config responses); a field's `description` there is
// the one source of its hint, so the editor and the server's own documentation cannot drift. The
// text below is used only where the schema has no description for a field (or none was sent).

import { isObject } from "./values.js";

/** @typedef {"root" | "default" | "id" | "label" | "program" | "path" | "fontFamily" | "fontSize" | "theme" | "notesDir" | "artServerUrl"} HintName */

/** @type {Record<HintName, string>} */
export const FALLBACK_HINTS = {
  root: "The folder shown in the workspace sidebar. “~/” means your home folder.",
  default: "Used when you open a directory directly.",
  id: "The short name used in the config file and for the default launcher. Lowercase letters, digits, “-” and “_”.",
  label: "Shown in menus. Leave blank to use the ID.",
  program: "The configured argv runs directly, without shell expansion.",
  path: "Relative to the workspace root. Leave blank to use the root itself.",
  fontFamily: "The font of the app's fixed-width text and every terminal. Leave blank for the bundled font.",
  fontSize: "Terminal text size in pixels (10 to 28). Leave blank for 15.",
  theme: "Light or dark colours. System follows the operating system's setting; choose one to override it.",
  artServerUrl: "Trusted Squad board art server. Restart Cockpit after saving.",
  notesDir: "Where scratch notes are saved. Relative to the workspace root; leave blank for notes/scratch.",
};

/**
 * @param {unknown} schema  the schema the server sent (any shape; nothing is assumed)
 * @param {string} collection  "launchers" or "servers": the schema property holding the items
 * @returns {Record<HintName, string>}
 */
export function hintsFrom(schema, collection) {
  const props = isObject(schema) && isObject(schema.properties) ? schema.properties : {};
  const items = isObject(props[collection]) ? props[collection].items : undefined;
  const itemProps = isObject(items) && isObject(items.properties) ? items.properties : {};
  const appearance = props.appearance;
  const appearanceProps = isObject(appearance) && isObject(appearance.properties) ? appearance.properties : {};
  /** @param {unknown} node @param {HintName} name */
  const pick = (node, name) =>
    isObject(node) && typeof node.description === "string" && node.description.trim()
      ? node.description.trim()
      : FALLBACK_HINTS[name];
  return {
    root: pick(props.root, "root"),
    default: pick(props.default, "default"),
    id: pick(itemProps.id, "id"),
    label: pick(itemProps.label, "label"),
    program: pick(itemProps.command, "program"),
    path: pick(itemProps.path, "path"),
    fontFamily: pick(appearanceProps.fontFamily, "fontFamily"),
    fontSize: pick(appearanceProps.fontSize, "fontSize"),
    theme: pick(appearanceProps.theme, "theme"),
    artServerUrl: pick(props.artServerUrl, "artServerUrl"),
    notesDir: pick(props.notesDir, "notesDir"),
  };
}
