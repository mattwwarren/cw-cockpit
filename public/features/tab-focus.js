// Focus mode wiring: the pure state machine (lib/tab-order.js) decides which workspace groups
// unfold and fold; this module owns the one settle timer and applies the plan to the groups.
// Rapid Ctrl+Tab never folds anything (the strip does not bounce under the cycling hand): groups
// fold when Ctrl is released (settleTabs) or 400 ms after any other kind of switch.
import { state } from "../core/state.js";
import { createFocusMode } from "../lib/tab-order.js";
import {
  collapseGroup,
  expandGroup,
  onManualGroupToggle,
  openGroups,
  refreshTabGroups,
  scrollTabIntoView,
  workspaceOf,
} from "./tab-groups.js";

/** @type {ReturnType<typeof createFocusMode> | null} */
let mode = null;
let timer = 0;

/** @param {import("../lib/tab-order.js").FocusPlan} plan */
function apply(plan) {
  let changed = false;
  for (const workspace of plan.unfold) changed = expandGroup(workspace) || changed;
  for (const workspace of plan.fold) changed = collapseGroup(workspace) || changed;
  if (changed) {
    refreshTabGroups();
    // Folding other groups shifts the strip; keep the active tab where the operator can see it.
    if (state.activeTab) scrollTabIntoView(state.activeTab);
  }
  if (plan.scheduleIdleIn !== null) {
    timer = window.setTimeout(() => {
      if (mode) apply(mode.onIdle(openGroups()));
    }, plan.scheduleIdleIn);
  }
}

/**
 * The active tab changed. `restore` is the startup restore: that tab's workspace is the settled
 * one and the saved fold state stands. `cycling` is a Ctrl+Tab / Ctrl+PageUp/Down switch.
 * @param {{ root: unknown }} tab
 * @param {{ restore: boolean, cycling: boolean }} how
 */
export function noteTabSwitch(tab, { restore, cycling }) {
  const workspace = workspaceOf(tab);
  if (!mode) mode = createFocusMode({ initialWorkspace: restore ? workspace : null });
  if (restore) return;
  // A new switch supersedes whatever settle was pending.
  window.clearTimeout(timer);
  apply(mode.onSwitch(workspace, { cycling }, openGroups()));
}

/** Ctrl was released (or the window lost focus): settle if a cycle was in progress. */
export function settleTabs() {
  if (mode) apply(mode.onCycleEnd(openGroups()));
}

onManualGroupToggle((workspace, open) => mode?.onManualToggle(workspace, open));
