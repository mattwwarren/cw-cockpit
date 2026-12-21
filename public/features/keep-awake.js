// Keeps the computer awake as `power.keepAwake` says (config.json, served with the launchers). The page
// decides, because it already has the configured mode and the live agent list; the desktop shell holds
// the actual power-save blocker (desktop-power.mjs). Outside the desktop app there is no shell to ask,
// so this does nothing. The agents poll calls syncKeepAwake() directly, as it does for the rail and the
// tabs, rather than this module listening for the poll: the Squad board's tests count listeners on the
// poll events as the board's own.

import { state } from "../core/state.js";
import { DEFAULT_KEEP_AWAKE, isKeepAwake, shouldHoldAwake } from "../lib/keep-awake.js";

/** @type {import("../lib/keep-awake.js").KeepAwake} */
let mode = DEFAULT_KEEP_AWAKE;
/** What main was last told: a reload starts from nothing held, so this starts false too. */
let held = false;

/**
 * Tells main whether to hold. A change is sent once; a hold is sent again on every call (main's side is
 * idempotent), so a hold main dropped without the page knowing, such as on a navigation the page did
 * not see, is asserted again at the next poll instead of staying lost.
 */
export function syncKeepAwake() {
  const hold = shouldHoldAwake(mode, state);
  if (!hold && !held) return;
  held = hold;
  window.CockpitDesktop?.setKeepAwake(hold);
}

/** @param {unknown} next  the configured mode; anything unusable is the default (off) */
export function applyKeepAwake(next) {
  mode = isKeepAwake(next) ? next : DEFAULT_KEEP_AWAKE;
  syncKeepAwake();
}
