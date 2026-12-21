// Keeps the computer awake as `power.keepAwake` says (config.json, served with the launchers). The page
// decides, because it already has the configured mode and the live agent list; the desktop shell holds
// the actual power-save blocker (desktop-power.mjs). Outside the desktop app there is no shell to ask,
// so this does nothing.

import { state } from "../core/state.js";
import { AGENTS_POLLED_EVENT } from "../lib/events.js";
import { DEFAULT_KEEP_AWAKE, isKeepAwake, shouldHoldAwake } from "../lib/keep-awake.js";

/** @type {import("../lib/keep-awake.js").KeepAwake} */
let mode = DEFAULT_KEEP_AWAKE;
/** What main was last told: a reload starts from nothing held, so this starts false too. */
let held = false;

function sync() {
  const hold = shouldHoldAwake(mode, state);
  if (hold === held) return;
  held = hold;
  window.CockpitDesktop?.setKeepAwake(hold);
}

/** @param {unknown} next  the configured mode; anything unusable is the default (off) */
export function applyKeepAwake(next) {
  mode = isKeepAwake(next) ? next : DEFAULT_KEEP_AWAKE;
  sync();
}

export function initKeepAwake() {
  window.addEventListener(AGENTS_POLLED_EVENT, sync);
}
