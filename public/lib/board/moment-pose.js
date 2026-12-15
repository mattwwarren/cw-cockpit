import { identityOf } from "./identity.js";
import { roundEven } from "./idle.js";
import {
  CONDITIONS,
  DEVOLVE_JOLT,
  DEVOLVE_SWAP,
  DURATION,
  HATCH_FLASH_END,
  HATCH_FLASH_PEAK_AT,
  HOLD_WALK,
  MOMENT_KIND,
  PULSE_BURST_MAX,
  PULSE_BURST_PEAK_AT,
  REVEAL,
  RING_OVERRIDE,
  WHITEOUT,
} from "./moment-model.js";

const clamp = (n, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, n));
const mix = (a, b, t) => roundEven(a + (b - a) * t);
const progress = (at, start, duration) => clamp((at - start) / duration);
const whiteoutStart = (moment) => moment.at + HOLD_WALK;
const whiteoutEnd = (moment) => whiteoutStart(moment) + WHITEOUT;
const revealStart = (moment) => Math.max(whiteoutEnd(moment), moment.releaseAt ?? Infinity);
export const expired = (moment, at) =>
  at >= (moment.kind === MOMENT_KIND.EVOLVE ? revealStart(moment) + REVEAL : moment.at + DURATION[moment.kind]);

function bodyPose(moment, at, target) {
  const duration = DURATION[moment.kind];
  const p = progress(at, moment.at, duration);
  let reveal = 1,
    flash = 0,
    x,
    y,
    px;
  if (moment.kind === MOMENT_KIND.EVOLVE) {
    const walk = progress(at, moment.at, HOLD_WALK);
    x = mix(moment.from.x, target.x, walk);
    y = mix(moment.from.y, target.y, walk);
    px = mix(moment.from.px, target.px, walk);
    const revealAt = revealStart(moment);
    reveal = progress(at, revealAt, REVEAL);
    flash = at >= whiteoutEnd(moment) ? 1 : progress(at, whiteoutStart(moment), WHITEOUT);
    if (at >= revealAt) flash = 1 - reveal;
  } else if (moment.kind === MOMENT_KIND.SINK) {
    x = mix(moment.from.x, target.x, p);
    y = mix(moment.from.y, target.y, p);
    px = mix(moment.from.px, target.px, p);
    reveal = 1 - p;
  } else if (moment.kind === MOMENT_KIND.DEVOLVE) {
    const jolt = p * p;
    x = mix(moment.from.x, target.x, jolt);
    y = mix(moment.from.y, target.y, jolt);
    px = mix(moment.from.px, target.px, jolt);
    flash = Math.max(0, 1 - p / DEVOLVE_JOLT);
  } else {
    const move = moment.hatchMove;
    const from = move ?? moment.from;
    const travel = move ? progress(at, move.at, moment.at + duration - move.at) : p;
    x = mix(from.x, target.x, travel);
    y = mix(from.y, target.y, travel);
    px = mix(from.px, target.px, travel);
  }
  if (moment.kind === MOMENT_KIND.HATCH) {
    flash =
      p <= 0
        ? 0
        : p < HATCH_FLASH_PEAK_AT
          ? p / HATCH_FLASH_PEAK_AT
          : p < HATCH_FLASH_END
            ? 1 - (p - HATCH_FLASH_PEAK_AT) / (HATCH_FLASH_END - HATCH_FLASH_PEAK_AT)
            : 0;
  }
  const swapAt = moment.at + DURATION[MOMENT_KIND.DEVOLVE] * DEVOLVE_SWAP;
  const devolveTier = moment.kind === MOMENT_KIND.DEVOLVE ? (at < swapAt ? moment.spriteFrom : moment.spriteTo) : null;
  const spriteFrom = devolveTier ?? moment.spriteFrom;
  const spriteTo = devolveTier ?? moment.spriteTo;
  if (moment.kind === MOMENT_KIND.FOLD || moment.kind === MOMENT_KIND.UNFOLD) flash = 1;
  return {
    ...identityOf(moment),
    kind: moment.kind,
    x,
    y,
    px,
    spriteFrom,
    spriteTo,
    flash,
    reveal,
    ringFrom: moment.ringFrom ?? moment.condition ?? CONDITIONS.CONTENT,
    ringTo: moment.ringTo ?? moment.condition ?? CONDITIONS.CONTENT,
    ringColorT: moment.pulse ? p : 1,
    ringBurst: moment.pulse
      ? PULSE_BURST_MAX * (p < PULSE_BURST_PEAK_AT ? p / PULSE_BURST_PEAK_AT : (1 - p) / (1 - PULSE_BURST_PEAK_AT))
      : 0,
    ringOverride: moment.kind === MOMENT_KIND.DEVOLVE && at < moment.at + RING_OVERRIDE ? CONDITIONS.CRITICAL : null,
    visible: px > 0,
  };
}

export function sampleBody(moment, at, placement) {
  if (!moment || expired(moment, at)) return null;
  return bodyPose(moment, at, moment.frozenTarget ?? placement ?? moment.from);
}

export function samplePulse(moment, at) {
  if (!moment || at >= moment.at + DURATION[MOMENT_KIND.PULSE]) return null;
  const p = progress(at, moment.at, DURATION[MOMENT_KIND.PULSE]);
  return {
    ringFrom: moment.fromCondition,
    ringTo: moment.toCondition,
    ringColorT: p,
    ringBurst:
      PULSE_BURST_MAX * (p < PULSE_BURST_PEAK_AT ? p / PULSE_BURST_PEAK_AT : (1 - p) / (1 - PULSE_BURST_PEAK_AT)),
    ringOverride: null,
  };
}

export function makePose(identity, body, pulse, placement, ticket) {
  if (!body && !pulse) return null;
  if (!body && !placement) return null;
  const condition = ticket?.condition ?? CONDITIONS.CONTENT;
  if (!body)
    return {
      ...identity,
      kind: MOMENT_KIND.PULSE,
      x: placement.x,
      y: placement.y,
      px: placement.px,
      spriteFrom: placement.tier,
      spriteTo: placement.tier,
      flash: 0,
      reveal: 1,
      ringFrom: pulse?.ringFrom ?? condition,
      ringTo: pulse?.ringTo ?? condition,
      ringColorT: pulse?.ringColorT ?? 1,
      ringBurst: pulse?.ringBurst ?? 0,
      ringOverride: pulse?.ringOverride ?? null,
      visible: true,
    };
  return {
    ...body,
    ...(pulse ?? {}),
    ringFrom: pulse?.ringFrom ?? condition,
    ringTo: pulse?.ringTo ?? condition,
    ringColorT: pulse?.ringColorT ?? 1,
    ringBurst: pulse?.ringBurst ?? 0,
    ringOverride: pulse?.ringOverride ?? body.ringOverride,
  };
}
