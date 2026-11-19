// Pure content of the pane "⋯" menu and the tab context menu: which entries, in which order, and
// which are disabled. No DOM and no state, importable from node. features/move-menu.js draws them.

/**
 * @typedef {object} MenuEntry
 * @property {"new-tab" | "to-tab" | "swap" | "left" | "right" | "rename"} action
 * @property {string} [id]  which tab or pane the entry acts on
 * @property {string} label
 * @property {string} [hint]  shown beside the label
 * @property {boolean} [disabled]
 * @property {string} [section]  a header drawn above the first entry of each section
 */

/**
 * Entries of a pane's menu: Move to new tab (disabled for a pane alone in its tab), one Move to tab
 * entry per other open tab (no cap), one Swap with entry per other pane of the tab.
 * @param {{ alone: boolean, siblings: { id: string, label: string }[], tabs: { id: string, label: string, hint?: string }[] }} spec
 * @returns {MenuEntry[]}
 */
export function paneMenuModel({ alone, siblings, tabs }) {
  /** @type {MenuEntry[]} */
  const entries = [
    alone
      ? { action: "new-tab", label: "Move to new tab", hint: "already alone in its tab", disabled: true }
      : { action: "new-tab", label: "Move to new tab" },
  ];
  for (const tab of tabs)
    entries.push({ action: "to-tab", id: tab.id, label: tab.label, hint: tab.hint, section: "Move to tab" });
  for (const pane of siblings) entries.push({ action: "swap", id: pane.id, label: pane.label, section: "Swap with" });
  return entries;
}

/**
 * Entries of a tab's menu: Move left and Move right inside its group, then Rename. An end position
 * (or a tab alone in its group) disables the move that has nowhere to go.
 * @param {{ index: number, count: number }} spec  the tab's place among its group's tabs
 * @returns {MenuEntry[]}
 */
export function tabMenuModel({ index, count }) {
  /** @type {MenuEntry} */
  const left = { action: "left", label: "Move left" };
  /** @type {MenuEntry} */
  const right = { action: "right", label: "Move right" };
  if (index <= 0) left.disabled = true;
  if (index >= count - 1) right.disabled = true;
  return [left, right, { action: "rename", label: "Rename…" }];
}
