// Moving a pane to another place without restarting its session: into its own tab, beside another
// pane (same tab or another tab), into another tab, or swapped with a neighbour. A moved pane keeps
// its terminal and socket: only its element is re-parented (R5). Every function returns true when
// something moved and false, with nothing changed, when the move is not allowed.
//
// This module sits outside the import cycle on purpose: it imports cycle members, and only
// move-menu.js and pane-drag.js (wired from app.js) import it.
import { focusBody } from "../core/dom.js";
import { state } from "../core/state.js";
import { edgeSplit, leavesOf } from "../lib/layout.js";
import { markFocus } from "./panes.js";
import { saveLayout } from "./persistence.js";
import { invalidateRail } from "./rail.js";
import { detachLeaf, insertSplit, swapPanes } from "./splits.js";
import { refreshTabGroups } from "./tab-groups.js";
import { activateTab, closeTab, createTab, refreshTab } from "./tabs.js";

/** Finds the pane model represented by a pane element. */
export const paneOf = (el) => [...state.panes.values()].find((pane) => pane.el === el);

/** Finds the tab model represented by a tab element. */
export const tabOf = (box) => state.tabList.find((tab) => tab.el === box);

// Server panes live in the Servers drawer, not in a tab's layout, so they never move.
const movable = (pane) => !pane.server && !pane.closed && Boolean(pane.tab);

// Repaints a tab after its tree changed.
function settle(tab) {
  markFocus(tab);
  refreshTab(tab);
}

// The tab's own save and repaint for a move that activates nothing, ending with the pane focused.
function finishInTab(tab, pane) {
  tab.focus = pane;
  settle(tab);
  refreshTabGroups(); // the tab's first pane may have changed, and with it its group
  invalidateRail();
  saveLayout();
  if (tab === state.activeTab) focusBody(pane);
}

/** Moves a pane into a new tab of its own (not offered for a pane that is alone in its tab). */
export function movePaneToNewTab(pane) {
  if (!movable(pane)) return false;
  const from = pane.tab;
  if (!detachLeaf(pane)) return false;
  settle(from);
  activateTab(createTab(pane.node, pane)); // one activation, one save, the pane focused
  return true;
}

/**
 * Moves a pane beside `target`: `edge` is "left", "right", "top" or "bottom" and the new split is 50/50.
 * In the same tab it splits that side of the target; from another tab the pane joins the target's tab,
 * which becomes active with the pane focused. A source tab left empty closes (the pane stays alive).
 * Saves exactly once on every path, and never saves a layout that lists the pane in two tabs.
 */
export function movePaneBeside(pane, target, edge) {
  const split = edgeSplit(edge);
  if (!split || pane === target || !movable(pane) || !movable(target)) return false;
  const { direction, before } = split;
  const from = pane.tab; // capture before insertSplit, which overwrites pane.tab with `to`
  const to = target.tab;
  if (from === to) {
    if (!detachLeaf(pane)) return false;
    insertSplit(target, pane, direction, before);
    finishInTab(to, pane);
    return true;
  }
  const alone = !pane.node.parent;
  if (!alone) {
    detachLeaf(pane);
    settle(from);
  }
  insertSplit(target, pane, direction, before); // sets pane.tab = to
  to.focus = pane;
  settle(to);
  const activates = state.activeTab !== to; // false only when `to` is already the active tab
  if (alone)
    closeTab(from, pane); // `from` leaves tabList before the one save; closeTab activates `to` when `activates`
  else if (activates) activateTab(to);
  if (!activates) {
    refreshTabGroups();
    invalidateRail();
    if (!alone) saveLayout(); // an alone move was already saved by closeTab
    focusBody(pane); // `to` is active and nothing else focused the pane
  }
  return true;
}

/** Moves a pane into another tab, to the right of that tab's focused pane. */
export function movePaneToTab(pane, tab) {
  if (!state.tabList.includes(tab) || tab === pane.tab) return false;
  return movePaneBeside(pane, tab.focus ?? leavesOf(tab.root)[0], "right");
}

/** Trades places with another pane of the same tab; the pane acted on keeps focus. */
export function swapWith(pane, other) {
  if (!movable(pane) || !movable(other) || !swapPanes(pane, other)) return false;
  finishInTab(pane.tab, pane);
  return true;
}
