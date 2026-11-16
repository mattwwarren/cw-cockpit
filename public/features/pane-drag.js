// Dragging a pane by its header, or a tab, with a mouse or pen. A pointer route to the same moves the
// "⋯" and tab menus offer from the keyboard (drag is never the only way). Touch never drags.
// This module is outside the import cycle: only app.js imports it.
import { closestFrom, tabsEl } from "../core/dom.js";
import { state } from "../core/state.js";
import { dropZone } from "../lib/layout.js";
import { dropIndex } from "../lib/tab-order.js";
import { movePaneBeside, movePaneToNewTab, movePaneToTab, swapWith } from "./pane-move.js";
import { saveLayout } from "./persistence.js";
import { groupTabsOf, moveTabInGroup } from "./tab-groups.js";

const THRESHOLD = 6; // px: below this a press stays an ordinary click

/** @typedef {{ left: number, top: number, width: number, height: number }} Rect */
/** @typedef {{ rect: Rect, run: () => boolean }} Target  what a drop here would do, and the mark that says so */

/**
 * The gesture in progress: null when nothing is pressed. `x`, `y` are the press point; `active` once
 * the pointer moved past the threshold; `cancelled` after Esc (the gesture lives on until release so
 * later Esc keydowns are still consumed).
 * @type {{ kind: "pane" | "tab", subject: any, x: number, y: number, active: boolean, cancelled: boolean, drop: Target | null } | null}
 */
let drag = null;
/** @type {HTMLElement | null} */
let markEl = null;

const paneOf = (el) => [...state.panes.values()].find((p) => p.el === el);
const tabOf = (box) => state.tabList.find((t) => t.el === box);

/** @param {Rect} rect @param {"left" | "right" | "top" | "bottom" | "center"} zone @returns {Rect} */
function halfOf(rect, zone) {
  const { left, top, width, height } = rect;
  if (zone === "left") return { left, top, width: width / 2, height };
  if (zone === "right") return { left: left + width / 2, top, width: width / 2, height };
  if (zone === "top") return { left, top, width, height: height / 2 };
  if (zone === "bottom") return { left, top: top + height / 2, width, height: height / 2 };
  return rect;
}

/** @param {Rect} rect */
function showMark(rect) {
  if (!markEl) {
    markEl = document.createElement("div");
    markEl.className = "dropmark";
  }
  if (!markEl.isConnected) document.body.append(markEl);
  markEl.style.left = `${rect.left}px`;
  markEl.style.top = `${rect.top}px`;
  markEl.style.width = `${rect.width}px`;
  markEl.style.height = `${rect.height}px`;
}

function clearVisuals() {
  markEl?.remove();
  document.body.classList.remove("dragging-pane");
}

// Esc cancels the drag but leaves the gesture alive until release.
function cancel() {
  if (!drag?.active || drag.cancelled) return;
  drag.cancelled = true;
  drag.drop = null;
  clearVisuals();
}

// The click that follows a release over what was dragged must not activate or close it.
function swallowNextClick() {
  const swallow = (e) => e.stopPropagation();
  document.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => document.removeEventListener("click", swallow, true), 0);
}

/** Ends the gesture. `drop` runs the move the mark showed; a pane move saves itself, a tab reorder is saved here. */
function finish(drop) {
  const g = drag;
  drag = null;
  clearVisuals();
  if (!g?.active) return;
  swallowNextClick();
  if (!drop || g.cancelled || !g.drop) return;
  const moved = g.drop.run();
  if (moved && g.kind === "tab") saveLayout();
}

/** What a drop of `pane` at (x, y) would do, or null (no valid target here). @returns {Target | null} */
function paneTarget(pane, x, y) {
  const hit = document.elementFromPoint(x, y);
  // A tab button wins over the strip: the tab boxes sit inside it.
  const box = hit?.closest("#tabs .tab");
  if (box) {
    const tab = tabOf(box);
    if (!tab || tab === pane.tab) return null; // a drop on the pane's own tab does nothing
    return { rect: box.getBoundingClientRect(), run: () => movePaneToTab(pane, tab) };
  }
  if (hit === tabsEl) {
    if (!pane.node.parent) return null; // alone in its tab: a new tab would change nothing
    return { rect: tabsEl.getBoundingClientRect(), run: () => movePaneToNewTab(pane) };
  }
  const over = paneOf(hit?.closest(".pane") ?? null);
  // Server-drawer panes and other tabs' panes are no targets; other tabs are reached by their buttons.
  if (!over || over === pane || over.tab !== pane.tab) return null;
  const rect = over.el.getBoundingClientRect();
  const zone = dropZone(rect, x, y);
  if (zone === "center") return { rect, run: () => swapWith(pane, over) };
  return { rect: halfOf(rect, zone), run: () => movePaneBeside(pane, over, zone) };
}

/** Where a tab dragged to `x` lands among its own group's tabs (it never leaves the group). @returns {Target | null} */
function tabTarget(tab, x) {
  const others = groupTabsOf(tab).filter((t) => t !== tab);
  if (!others.length) return null;
  const centers = others.map((t) => {
    const r = t.el.getBoundingClientRect();
    return r.left + r.width / 2;
  });
  const index = dropIndex(centers, x);
  // The mark highlights the tab the dragged one lands next to: before it, or after the last one.
  const next = others[Math.min(index, others.length - 1)];
  return { rect: next.el.getBoundingClientRect(), run: () => moveTabInGroup(tab, index) };
}

function onPointerDown(e) {
  finish(false); // a gesture that lost its release ends here
  if (e.button !== 0 || e.pointerType === "touch") return;
  const head = closestFrom(e, ".phead");
  const main = head ? null : closestFrom(e, "#tabs .tab .tabmain");
  /** @type {any} */
  let subject;
  let kind;
  if (head && !closestFrom(e, ".pbtn")) {
    subject = paneOf(head.closest(".pane"));
    kind = "pane";
    if (!subject || subject.server || subject.closed || !subject.tab) return;
  } else if (main) {
    subject = tabOf(main.closest(".tab"));
    kind = "tab";
    if (!subject) return;
  } else return;
  drag = { kind, subject, x: e.clientX, y: e.clientY, active: false, cancelled: false, drop: null };
}

function onPointerMove(e) {
  if (!drag) return;
  // A move that reports no button held means the release was lost: end here so Esc is the terminal's again.
  if (e.buttons === 0) return finish(false);
  if (drag.cancelled) return;
  if (!drag.active) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < THRESHOLD) return;
    drag.active = true;
    document.body.classList.add("dragging-pane");
  }
  drag.drop =
    drag.kind === "pane" ? paneTarget(drag.subject, e.clientX, e.clientY) : tabTarget(drag.subject, e.clientX);
  if (drag.drop) showMark(drag.drop.rect);
  else markEl?.remove();
}

export function initPaneDrag() {
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointermove", onPointerMove);
  document.addEventListener("pointerup", () => {
    if (drag) finish(true);
  });
  document.addEventListener("pointercancel", () => finish(false));
  window.addEventListener("blur", () => finish(false));
  // Esc (R9): the one key this change handles, and only as the keyboard half of an active pointer drag.
  // The press that started a header drag focused the pane's terminal, and in a Claude Code pane a stray
  // Esc interrupts the agent, so while the button is held Esc cancels the drag and goes no further.
  // Outside an active drag Esc is never touched and always reaches the terminal. Not an app shortcut.
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !drag?.active) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    },
    true,
  );
}
