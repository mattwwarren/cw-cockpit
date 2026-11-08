// Split nodes of a tab's layout tree: the DOM box, the draggable divider and ratio handling.
import { el } from "../core/dom.js";
import { saveLayout } from "./persistence.js";
import { refreshTab } from "./tabs.js";

const MIN_PANE = 120; // px: the smallest a split child may be dragged to
const DIVIDER = 8; // px: divider thickness (keep in sync with .divider in styles/panes.css)

export function applyRatio(split) {
  // x1000 so flex-grow values always sum to >= 1 and fill the container.
  split.a.el.style.flex = `${split.ratio * 1000} 1 0px`;
  split.b.el.style.flex = `${(1 - split.ratio) * 1000} 1 0px`;
}

function setRatio(split, r) {
  const rect = split.el.getBoundingClientRect();
  const total = (split.dir === "row" ? rect.width : rect.height) - DIVIDER;
  const min = total > 2 * MIN_PANE ? MIN_PANE / total : 0.5;
  split.ratio = Number.isFinite(r) ? Math.min(1 - min, Math.max(min, r)) : 0.5;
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
  divider.title = "drag to resize";
  divider.tabIndex = 0;
  const split = {
    type: "split",
    dir: direction,
    ratio: Math.min(0.95, Math.max(0.05, ratio)),
    a,
    b,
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

export function insertSplit(target, fresh, direction) {
  const tab = target.tab;
  const tnode = target.node;
  const parent = tnode.parent;
  const marker = document.createElement("div");
  tnode.el.replaceWith(marker);
  const split = makeSplit(direction, 0.5, tnode, fresh.node);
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
