import { conditionOf } from "./evolution.js";

export const MOMENT_KIND = Object.freeze({
  EVOLVE: "evolve",
  DEVOLVE: "devolve",
  HATCH: "hatch",
  ASCEND: "ascend",
  SINK: "sink",
  SHIFT: "shift",
  FOLD: "fold",
  UNFOLD: "unfold",
  PULSE: "pulse",
});
export const DURATION = Object.freeze({
  [MOMENT_KIND.EVOLVE]: 2,
  [MOMENT_KIND.DEVOLVE]: 1.4,
  [MOMENT_KIND.HATCH]: 1.2,
  [MOMENT_KIND.ASCEND]: 2,
  [MOMENT_KIND.SINK]: 1,
  [MOMENT_KIND.SHIFT]: 0.5,
  [MOMENT_KIND.FOLD]: 0.6,
  [MOMENT_KIND.UNFOLD]: 0.8,
  [MOMENT_KIND.PULSE]: 0.8,
  interaction: 0.4,
});
export const HOLD_WALK = 0.8;
export const WHITEOUT = 0.6;
export const REVEAL = 0.6;
export const RING_OVERRIDE = 0.3;
export const DEVOLVE_SWAP = 0.5;
export const DEVOLVE_JOLT = 0.5;
export const PULSE_BURST_PEAK_AT = 0.3;
export const PULSE_BURST_MAX = 1.3;
export const HATCH_FLASH_PEAK_AT = 0.15;
export const HATCH_FLASH_END = 0.4;
export const LIVE_STATUS = "running";
export const CONDITIONS = Object.freeze({
  CONTENT: conditionOf({ status: LIVE_STATUS, idleMin: 0 }),
  CRITICAL: conditionOf({ recommend: "STOP" }),
});
