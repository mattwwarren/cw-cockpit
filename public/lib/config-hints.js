// Hint text for the config editor's fields. The server sends its JSON Schema with the config
// (`schema` in the /api/config and /api/server-config responses); a field's `description` there is
// the one source of its hint, so the editor and the server's own documentation cannot drift. The
// text below is used only where the schema has no description for a field (or none was sent).

/** @typedef {"root" | "default" | "id" | "label" | "program" | "path"} HintName */

/** @type {Record<HintName, string>} */
export const FALLBACK_HINTS = {
  root: "The folder shown in the workspace sidebar. “~/” means your home folder.",
  default: "Used when you open a directory directly.",
  id: "The short name used in the config file and for the default launcher. Lowercase letters, digits, “-” and “_”.",
  label: "Shown in menus. Leave blank to use the ID.",
  program: "Run directly, not through a shell.",
  path: "Relative to the workspace root. Leave blank to use the root itself.",
};

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);

/**
 * @param {unknown} schema  the schema the server sent (any shape; nothing is assumed)
 * @param {string} collection  "launchers" or "servers": the schema property holding the items
 * @returns {Record<HintName, string>}
 */
export function hintsFrom(schema, collection) {
  const props = isObject(schema) && isObject(schema.properties) ? schema.properties : {};
  const items = isObject(props[collection]) ? props[collection].items : undefined;
  const itemProps = isObject(items) && isObject(items.properties) ? items.properties : {};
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
  };
}
