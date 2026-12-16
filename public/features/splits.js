// Split nodes of a tab's layout tree: the DOM box, the draggable divider and ratio handling.
import { el } from "../core/dom.js";
import { clampSplitRatio, leavesOf, swapLeaves, unlinkLeaf } from "../lib/layout.js";
import { saveLayout } from "./persistence.js";
import { refreshTab } from "./tabs.js";

const DIVIDER = 8; // px: divider thickness (keep in sync with .divider in styles/panes.css)
export const splitDividerWidth = () => DIVIDER;

export function applyRatio(split) {
  // x1000 so flex-grow values always sum to >= 1 and fill the container.
  split.a.el.style.flex = `${split.ratio * 1000} 1 0px`;
  split.b.el.style.flex = `${(1 - split.ratio) * 1000} 1 0px`;
  split.divider.setAttribute("aria-valuenow", String(Number((split.ratio * 100).toFixed(2))));
}

function setRatio(split, r) {
  const rect = split.el.getBoundingClientRect();
  const total = (split.dir === "row" ? rect.width : rect.height) - DIVIDER;
  split.ratio = clampSplitRatio(r, total);
  applyRatio(split);
}

function wireDivider(split, divider) {
  let dragging = false;
  const move = (e) => {
    const rect = split.el.getBoundingClientRect();
    const horizontal = split.dir === "row";
    const total = (horizontal ? rect.width : rect.height) - DIVIDER;
    const pos = (horizontal ? e.clientX - rect.left : e.clientY - rect.top) - DIVIDER / 2;
    setRatio(split, pos / total);
  };
  divider.addEventListener("pointerdown", (e) => {
    dragging = true;
    divider.classList.add("drag");
    try {
      divider.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer ids cannot be captured; the drag still tracks the divider */
    }
    e.preventDefault();
  });
  divider.addEventListener("pointermove", (e) => {
    if (dragging) move(e);
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    divider.classList.remove("drag");
    saveLayout();
  };
  divider.addEventListener("pointerup", end);
  divider.addEventListener("pointercancel", end);
  divider.addEventListener("keydown", (e) => {
    const keys = split.dir === "row" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    const i = keys.indexOf(e.key);
    if (i < 0) return;
    e.preventDefault();
    setRatio(split, split.ratio + (i === 0 ? -0.03 : 0.03));
    saveLayout();
  });
}

export function makeSplit(direction, ratio, a, b) {
  const box = el("div", `split ${direction === "row" ? "h" : "v"}`);
  const divider = el("div", `divider ${direction === "row" ? "h" : "v"}`);
  divider.setAttribute("role", "separator");
  divider.setAttribute("aria-orientation", direction === "row" ? "vertical" : "horizontal");
  divider.setAttribute("aria-label", "resize panes");
  divider.setAttribute("aria-valuemin", "0");
  divider.setAttribute("aria-valuemax", "100");
  divider.title = "drag to resize";
  divider.tabIndex = 0;
  const split = {
    type: "split",
    dir: direction,
    ratio: clampSplitRatio(ratio),
    a,
    b,
    divider,
    el: box,
    parent: null,
  };
  a.parent = split;
  b.parent = split;
  box.append(a.el, divider, b.el);
  applyRatio(split);
  wireDivider(split, divider);
  return split;
}

/**
 * Puts `fresh` (a pane with no parent: new, or just detached) beside `target` in a new split with a
 * 50/50 ratio. `before` makes `fresh` the first child. The caller guarantees `target.tab` is set;
 * nothing is saved here.
 * @param {any} target
 * @param {any} fresh
 * @param {"row" | "col"} direction
 * @param {boolean} [before]
 */
export function insertSplit(target, fresh, direction, before = false) {
  const tab = target.tab;
  const tnode = target.node;
  const parent = tnode.parent;
  const marker = document.createElement("div");
  tnode.el.replaceWith(marker);
  const split = before ? makeSplit(direction, 0.5, fresh.node, tnode) : makeSplit(direction, 0.5, tnode, fresh.node);
  marker.replaceWith(split.el);
  split.parent = parent;
  if (parent) {
    if (parent.a === tnode) parent.a = split;
    else parent.b = split;
    applyRatio(parent);
  } else {
    tab.root = split;
    split.el.style.flex = "1 1 0px";
  }
  fresh.tab = tab;
  refreshTab(tab);
}

/**
 * Takes a pane out of its tab's layout and lets its sibling fill the space. The pane is not
 * disposed: its terminal stays in `pane.el`, which is now outside the document, and its node has no
 * parent, so `createTab(pane.node, pane)` and `insertSplit(..., pane, ...)` accept it. False, and
 * nothing changed, when the pane has no tab or is the only one in it. The caller repaints focus
 * marks, labels and groups, and saves.
 * @param {any} pane
 * @returns {boolean}
 */
export function detachLeaf(pane) {
  const tab = pane.tab;
  const cut = tab ? unlinkLeaf(pane.node) : null;
  if (!tab || !cut) return false;
  const { sibling, parent, grand } = cut;
  parent.el.replaceWith(sibling.el);
  if (grand) applyRatio(grand);
  else {
    tab.root = sibling;
    sibling.el.style.flex = "1 1 0px";
  }
  if (tab.focus === pane) tab.focus = leavesOf(sibling)[0];
  return true;
}

/**
 * Trades the places of two panes of one tab, in the tree and in the DOM; each slot keeps its ratio.
 * False, and nothing changed, for the same pane twice, a pane with no tab or no parent, or panes of
 * different tabs. Focus and saving are the caller's.
 * @param {any} a
 * @param {any} b
 * @returns {boolean}
 */
export function swapPanes(a, b) {
  if (a === b || !a.tab || a.tab !== b.tab || !a.node.parent || !b.node.parent) return false;
  const pa = a.node.parent;
  const pb = b.node.parent;
  const markerA = document.createElement("div");
  const markerB = document.createElement("div");
  a.el.replaceWith(markerA);
  b.el.replaceWith(markerB);
  markerA.replaceWith(b.el);
  markerB.replaceWith(a.el);
  swapLeaves(a.node, b.node);
  applyRatio(pa);
  if (pb !== pa) applyRatio(pb);
  return true;
}
