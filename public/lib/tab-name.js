// The name an operator gives a tab. Pure: no DOM, importable from node.

export const TAB_NAME_MAX = 60;

/**
 * The name to keep, or null when there is nothing to show (the tab goes back to its automatic name).
 * Also reads saved layouts, so anything that is not a string is no name.
 * @param {unknown} text
 * @returns {string | null}
 */
export function cleanTabName(text) {
  if (typeof text !== "string") return null;
  const name = text
    .replace(/[\t\r\n]+/g, " ")
    .replace(/\p{Cc}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, TAB_NAME_MAX)
    .trim();
  return name || null;
}
