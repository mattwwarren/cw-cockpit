// The `power.keepAwake` setting (config.schema.json): its modes and the one rule that turns a mode and
// the live agent list into "hold the computer awake or not". Pure and shared: the server reads the mode
// with the schema, the page applies this rule, and a test pins the schema's options to these constants.

import { dotClass } from "./sessions.js";

/** @typedef {"off" | "while-working" | "always"} KeepAwake */

/** @type {readonly KeepAwake[]} */
export const KEEP_AWAKE_MODES = ["off", "while-working", "always"];
export const DEFAULT_KEEP_AWAKE = "off";

/** @param {unknown} value @returns {value is KeepAwake} */
export const isKeepAwake = (value) =>
  typeof value === "string" && KEEP_AWAKE_MODES.includes(/** @type {KeepAwake} */ (value));

/**
 * Whether to hold the computer awake. "while-working" needs a poll that actually answered: a failed
 * poll says nothing about the sessions, so it never holds (the next good poll decides again).
 * @param {unknown} mode
 * @param {{ agents: readonly object[], agentsOk: boolean }} live
 */
export function shouldHoldAwake(mode, { agents, agentsOk }) {
  if (mode === "always") return true;
  if (mode !== "while-working" || !agentsOk) return false;
  return agents.some((agent) => dotClass(agent) === "working");
}
