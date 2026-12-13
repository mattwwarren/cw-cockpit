import { identityOf } from "./identity.js";
import { roundEven } from "./idle.js";
import {
  DEVOLVE_JOLT,
  DEVOLVE_SWAP,
  DURATION,
  HATCH_FLASH_END,
  HATCH_FLASH_PEAK_AT,
  HOLD_WALK,
  PULSE_BURST_MAX,
  PULSE_BURST_PEAK_AT,
  REVEAL,
  RING_OVERRIDE,
  WHITEOUT,
} from "./moment-model.js";

const clamp = (n, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, n));
const mix = (a, b, t) => roundEven(a + (b - a) * t);
const progress = (at, start, duration) => clamp((at - start) / duration);
export const expired = (moment, at) => {
  if (moment.kind === "evolve") {
    if (moment.releaseAt === null) return false;
    return at >= Math.max(moment.at + HOLD_WALK + WHITEOUT, moment.releaseAt) + REVEAL;
  }
  return at >= moment.endAt;
};

function bodyPose(moment, at, target) {
  const p = progress(at, moment.at, DURATION[moment.kind]);
  let reveal = 1,
    flash = 0,
    x,
    y,
    px;
  if (moment.kind === "evolve") {
    x = mix(moment.from.x, target.x, Math.min(1, (at - moment.at) / HOLD_WALK));
    y = mix(moment.from.y, target.y, Math.min(1, (at - moment.at) / HOLD_WALK));
    px = mix(moment.from.px, target.px, Math.min(1, (at - moment.at) / HOLD_WALK));
    const whiteAt = moment.at + HOLD_WALK;
    flash = at < whiteAt ? 0 : progress(at, whiteAt, WHITEOUT);
    const revealAt = Math.max(whiteAt + WHITEOUT, moment.releaseAt ?? Infinity);
    reveal = Number.isFinite(revealAt) ? progress(at, revealAt, REVEAL) : 0;
    if (moment.releaseAt !== null) flash = 1 - reveal;
  } else if (moment.kind === "sink") {
    x = mix(moment.from.x, target.x, p);
    y = mix(moment.from.y, target.y, p);
    px = mix(moment.from.px, target.px, p);
    reveal = 1 - p;
  } else if (moment.kind === "devolve") {
    const jolt = p * p;
    x = mix(moment.from.x, target.x, jolt);
    y = mix(moment.from.y, target.y, jolt);
    px = mix(moment.from.px, target.px, jolt);
    flash = Math.max(0, 1 - p / DEVOLVE_JOLT);
  } else {
    x = mix(moment.from.x, target.x, p);
    y = mix(moment.from.y, target.y, p);
    px = mix(moment.from.px, target.px, p);
  }
  const devolveTier = moment.kind === "devolve" ? (p < DEVOLVE_SWAP ? moment.spriteFrom : moment.spriteTo) : null;
  const spriteFrom = devolveTier ?? moment.spriteFrom;
  const spriteTo = moment.kind === "devolve" ? spriteFrom : moment.spriteTo;
  if (moment.kind === "hatch") {
    flash =
      p <= 0
        ? 0
        : p < HATCH_FLASH_PEAK_AT
          ? p / HATCH_FLASH_PEAK_AT
          : p < HATCH_FLASH_END
            ? 1 - (p - HATCH_FLASH_PEAK_AT) / (HATCH_FLASH_END - HATCH_FLASH_PEAK_AT)
            : 0;
  }
  if (moment.kind === "fold" || moment.kind === "unfold") flash = 1;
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
    ringFrom: moment.ringFrom ?? moment.condition ?? "content",
    ringTo: moment.ringTo ?? moment.condition ?? "content",
    ringColorT: moment.pulse ? p : 1,
    ringBurst: moment.pulse
      ? PULSE_BURST_MAX * (p < PULSE_BURST_PEAK_AT ? p / PULSE_BURST_PEAK_AT : (1 - p) / (1 - PULSE_BURST_PEAK_AT))
      : 0,
    ringOverride: moment.kind === "devolve" && at < moment.at + RING_OVERRIDE ? "critical" : null,
    visible: px > 0,
  };
}

export function sampleBody(moment, at, target = moment.target) {
  if (!moment || expired(moment, at)) return null;
  const pose = bodyPose(moment, at, target ?? moment.target ?? moment.from);
  if (
    moment.kind === "evolve" &&
    moment.releaseAt !== null &&
    at >= Math.max(moment.at + HOLD_WALK + WHITEOUT, moment.releaseAt) + REVEAL
  )
    return null;
  return pose;
}

export function samplePulse(moment, at) {
  if (!moment || at >= moment.at + DURATION.pulse) return null;
  const p = progress(at, moment.at, DURATION.pulse);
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
  const condition = ticket?.condition ?? "content";
  if (!body)
    return {
      ...identity,
      kind: "pulse",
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
