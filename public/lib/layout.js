// Pure layout-tree logic: no DOM, no state. Importable from node for unit tests.
//   runtime node: {type:"leaf", pane} | {type:"split", dir:"row"|"col", ratio, a, b}
//   saved spec:   {t:"p", k, id, label} | {t:"s", d, r, a, b}  (short keys: it is stored in localStorage)

import { KIND_CLAUDE, KIND_TMUX } from "./kinds.js";

// A pane's identity in the panes map and in saved layouts.
export const paneKey = (kind, sid) => (kind === KIND_TMUX ? `${KIND_TMUX}:${sid}` : sid);

export function leavesOf(node) {
  return node.type === "leaf" ? [node.pane] : [...leavesOf(node.a), ...leavesOf(node.b)];
}

export function serializeNode(node) {
  if (node.type === "leaf") return { t: "p", k: node.pane.kind, id: node.pane.sid, label: node.pane.label };
  return { t: "s", d: node.dir, r: node.ratio, a: serializeNode(node.a), b: serializeNode(node.b) };
}

// Defensive shape check: anything malformed anywhere in a tab drops that tab.
export function cleanSpec(raw, depth = 0) {
  if (!raw || typeof raw !== "object" || depth > 12) return null;
  if (raw.t === "p") {
    if ((raw.k !== KIND_CLAUDE && raw.k !== KIND_TMUX) || typeof raw.id !== "string" || !raw.id) return null;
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

export const specLeaves = (spec) => (spec.t === "p" ? [spec] : [...specLeaves(spec.a), ...specLeaves(spec.b)]);
