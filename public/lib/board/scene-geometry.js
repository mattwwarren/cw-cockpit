import { BAND_BOTTOMS, BAND_TOPS, BODY_SIZES, FIELD } from "./layout.js";
import { MOMENT_KIND } from "./moment-model.js";

export const BOARD_WIDTH = 640;
export const BOARD_HEIGHT = 360;
export const ROSTER_HIT_TOP = FIELD.bottom - 10;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const rect = (x, y, px) => Object.freeze({ x, y, px });

function fitRestingX(x, base, offset, left, right) {
  // Spread the edge correction over one body width so adjacent placements keep their order.
  const start = FIELD.left + offset;
  const end = BOARD_WIDTH - base + offset;
  const push = Math.max(0, left - start) * clamp(1 - (x - start) / base, 0, 1);
  const pull = Math.max(0, end - right) * clamp(1 - (end - x) / base, 0, 1);
  return x + push - pull;
}

export function fitBody(box, { placement = null, ticket = null, multiplier = 1, idle = { x: 0, y: 0 } } = {}) {
  const { FOLD, UNFOLD, SHIFT } = MOMENT_KIND;
  const gutter = box.kind === FOLD || box.kind === UNFOLD;
  const resting =
    !box.kind || (placement && ticket && box.x === placement.x && box.y === placement.y && box.px === placement.px);
  const tier = ticket?.tier ?? box.spriteTo ?? box.tier;
  const px = Math.round(box.px * multiplier);
  const offset = Math.floor((box.px - px) / 2);
  const left = gutter && !resting ? 0 : px === box.px ? FIELD.left : FIELD.left + 2;
  const top = BAND_TOPS[tier];
  const bottom = BAND_BOTTOMS[tier] - px - (ticket && px > box.px ? 3 : 0);
  let y = box.y + offset + idle.y;
  if ((resting || gutter || box.kind === SHIFT || idle.y) && bottom >= top) y = clamp(y, top, bottom);
  const right = BOARD_WIDTH - px;
  const x = box.x + offset;
  const fittedX = resting ? fitRestingX(x, box.px, offset, left, right) : x;
  return rect(clamp(fittedX + idle.x, left, right), y, px);
}

export function bodyMarks(box, ticket) {
  const { ghostTier, wear = 0 } = ticket ?? {};
  const size = BODY_SIZES[ghostTier];
  const ghost = size
    ? rect(
        clamp(box.x + Math.floor(box.px / 2) - Math.floor(size / 2), FIELD.left, BOARD_WIDTH - size),
        Math.floor((BAND_TOPS[ghostTier] + BAND_BOTTOMS[ghostTier] - size) / 2),
        size,
      )
    : null;
  const pips = Object.freeze(
    Array.from({ length: Math.min(wear, 8) }, (_, i) =>
      rect(Math.min(box.x, BOARD_WIDTH - (Math.min(wear, 8) - 1) * 4 - 2) + i * 4, box.y + box.px + 2, 2),
    ),
  );
  return { ghost, pips };
}

export function boardViewport(width, height, deviceScale = 1) {
  const scale = Math.min(width / BOARD_WIDTH, height / BOARD_HEIGHT);
  return {
    scale,
    x: (width - BOARD_WIDTH * scale) / 2,
    y: (height - BOARD_HEIGHT * scale) / 2,
    deviceScale: Math.min(2, deviceScale),
  };
}

export function boardPoint(view, x, y) {
  if (!(view?.scale > 0)) return null;
  const px = (x - view.x) / view.scale;
  const py = (y - view.y) / view.scale;
  return px >= 0 && px < BOARD_WIDTH && py >= 0 && py < BOARD_HEIGHT ? { x: px, y: py } : null;
}
