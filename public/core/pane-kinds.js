// The pane-kind registry: a feature registers how its kind restores (and, optionally, its
// sourceDecided check), so persistence can restore it without importing the feature. Imports
// nothing: the registry is a leaf every layer may use.

/**
 * How a kind restores. `restore` builds the pane for a saved leaf (or returns null when it cannot);
 * `sourceDecided` says whether the source behind the kind has answered (optional, default: the
 * caller's own check).
 * @typedef {{ restore: (spec: { id: string, label: string }) => { key: string, node: unknown, tab?: unknown } | null, sourceDecided?: () => boolean }} PaneKindDef
 */

/** @type {Map<string, PaneKindDef>} */
const kinds = new Map();

/**
 * @param {string} kind
 * @param {PaneKindDef} def
 */
export function registerPaneKind(kind, def) {
  kinds.set(kind, def);
}

/** @param {string} kind */
export function paneKindDef(kind) {
  return kinds.get(kind);
}
