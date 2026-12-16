// Pure layout-tree logic: no DOM, no state. Importable from node for unit tests.
//   runtime node: {type:"leaf", pane} | {type:"split", dir:"row"|"col", ratio, a, b}
//   saved spec:   {t:"p", k, id, label} | {t:"s", d, r, a, b}  (short keys: it is stored in localStorage)

import { BOARD_ID, isPaneKind, KIND_BOARD, KIND_CLAUDE } from "./kinds.js";

// A pane's identity in the panes map and in saved layouts. A Claude agent keeps its bare id (the
// shape saved layouts already use); every other kind is namespaced by its kind.
export const paneKey = (kind, sid) => (kind === KIND_CLAUDE ? sid : `${kind}:${sid}`);
export const BOARD_KEY = paneKey(KIND_BOARD, BOARD_ID);

export function leavesOf(node) {
  return node.type === "leaf" ? [node.pane] : [...leavesOf(node.a), ...leavesOf(node.b)];
}

export function serializeNode(node) {
  if (node.type === "leaf") return { t: "p", k: node.pane.kind, id: node.pane.sid, label: node.pane.label };
  return { t: "s", d: node.dir, r: node.ratio, a: serializeNode(node.a), b: serializeNode(node.b) };
}

/** Clamp a split ratio to construction bounds or measured minimum-pane bounds. */
export function clampSplitRatio(ratio, usableSpan) {
  if (!Number.isFinite(ratio)) return 0.5;
  if (usableSpan === undefined) return Math.min(0.95, Math.max(0.05, ratio));
  if (!Number.isFinite(usableSpan) || usableSpan <= 240) return 0.5;
  const min = 120 / usableSpan;
  return Math.min(1 - min, Math.max(min, ratio));
}

// Defensive shape check: anything malformed anywhere in a tab drops that tab.
export function cleanSpec(raw, depth = 0) {
  if (!raw || typeof raw !== "object" || depth > 12) return null;
  if (raw.t === "p") {
    if (!isPaneKind(raw.k)) return null;
    if (raw.k === KIND_BOARD)
      return { t: "p", k: raw.k, id: typeof raw.id === "string" ? raw.id : null, label: "Squad board" };
    if (typeof raw.id !== "string" || !raw.id) return null;
    return { t: "p", k: raw.k, id: raw.id, label: typeof raw.label === "string" ? raw.label : raw.id };
  }
  if (raw.t === "s") {
    if ((raw.d !== "row" && raw.d !== "col") || typeof raw.r !== "number" || !Number.isFinite(raw.r)) return null;
    const a = cleanSpec(raw.a, depth + 1);
    const b = cleanSpec(raw.b, depth + 1);
    return a && b ? { t: "s", d: raw.d, r: raw.r, a, b } : null;
  }
  return null;
}

/** Remove invalid and duplicate singleton board leaves, collapsing any empty split branches. */
export function pruneBoardSpecs(tabs) {
  let seen = false;
  const prune = (spec) => {
    if (!spec) return null;
    if (spec.t === "p") {
      if (spec.k !== KIND_BOARD) return spec;
      if (spec.id !== BOARD_ID || seen) return null;
      seen = true;
      return spec;
    }
    const a = prune(spec.a);
    const b = prune(spec.b);
    if (!a) return b;
    if (!b) return a;
    return { ...spec, a, b };
  };
  return tabs.map((tab) => ({ ...tab, spec: prune(tab.spec) }));
}

export const specLeaves = (spec) => (spec.t === "p" ? [spec] : [...specLeaves(spec.a), ...specLeaves(spec.b)]);

/**
 * Which part of a pane a pointer is over: the middle (swap) or the nearest edge (split that side).
 * A point exactly on the 0.25 band boundary is an edge. A corner goes to the nearer edge. The rect
 * must have a size: the caller only hit-tests rendered panes.
 * @param {{ left: number, top: number, width: number, height: number }} rect
 * @param {number} x
 * @param {number} y
 * @returns {"left" | "right" | "top" | "bottom" | "center"}
 */
export function dropZone(rect, x, y) {
  const fx = (x - rect.left) / rect.width;
  const fy = (y - rect.top) / rect.height;
  const dx = Math.min(fx, 1 - fx);
  const dy = Math.min(fy, 1 - fy);
  if (Math.min(dx, dy) > 0.25) return "center";
  if (dx <= dy) return fx < 0.5 ? "left" : "right";
  return fy < 0.5 ? "top" : "bottom";
}

/**
 * The split a drop on an edge makes. `before` means the moved pane becomes the first child.
 * Anything that is not one of the four edges is a rejection (null), not a guess.
 * @param {string} edge
 * @returns {{ direction: "row" | "col", before: boolean } | null}
 */
export function edgeSplit(edge) {
  if (edge === "left") return { direction: "row", before: true };
  if (edge === "right") return { direction: "row", before: false };
  if (edge === "top") return { direction: "col", before: true };
  if (edge === "bottom") return { direction: "col", before: false };
  return null;
}

/**
 * Cuts a leaf out of its tree (pointers only, no DOM): its sibling takes the parent split's place
 * under the grandparent, or becomes the root when there is none. Null, and nothing changed, for a
 * leaf with no parent.
 * @returns {{ sibling: any, parent: any, grand: any } | null}
 */
export function unlinkLeaf(leaf) {
  const parent = leaf.parent;
  if (!parent) return null;
  const sibling = parent.a === leaf ? parent.b : parent.a;
  const grand = parent.parent;
  sibling.parent = grand;
  if (grand) {
    if (grand.a === parent) grand.a = sibling;
    else grand.b = sibling;
  }
  leaf.parent = null;
  return { sibling, parent, grand };
}

/**
 * Trades the slots of two leaves in the tree (pointers only). The same leaf is a no-op; both
 * leaves must have a parent.
 */
export function swapLeaves(x, y) {
  if (x === y) return;
  const px = x.parent;
  const py = y.parent;
  const xIsA = px.a === x;
  const yIsA = py.a === y;
  if (xIsA) px.a = y;
  else px.b = y;
  if (yIsA) py.a = x;
  else py.b = x;
  x.parent = py;
  y.parent = px;
}
