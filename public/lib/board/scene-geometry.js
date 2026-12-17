import { BAND_BOTTOMS, BAND_TOPS, BODY_SIZES, FIELD } from "./layout.js";
import { MOMENT_KIND } from "./moment-model.js";

export const BOARD_WIDTH = 640;
export const BOARD_HEIGHT = 360;
export const ROSTER_HIT_TOP = FIELD.bottom - 10;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const rect = (x, y, px) => Object.freeze({ x, y, px });
const PICK_STRIP = 4;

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

// Put a usable strip of each overlapping body to the left of later paint.
export function spaceCrowdedBodies(rectangles) {
  const fitted = [...rectangles];
  const byX = rectangles.map(({ x }, index) => ({ x, index })).sort((a, b) => a.x - b.x);
  for (let start = 0; start < byX.length; ) {
    let end = start;
    let edge = -Infinity;
    let width = 0;
    do {
      const { x, px } = rectangles[byX[end++].index];
      edge = Math.max(edge, x + px);
      width = Math.max(width, px);
    } while (end < byX.length && byX[end].x < edge);
    const group = byX
      .slice(start, end)
      .map(({ index }) => index)
      .sort((a, b) => a - b);
    const gap = Math.min(PICK_STRIP, (FIELD.right - FIELD.left - width) / Math.max(1, group.length - 1));
    let limit = FIELD.right;
    for (let i = group.length - 1; i >= 0; i--) {
      const index = group[i];
      const { x, y, px } = rectangles[index];
      const left = clamp(x, FIELD.left + i * gap, limit);
      fitted[index] = left === x ? rectangles[index] : rect(left, y, px);
      limit = left - gap;
    }
    start = end;
  }
  return fitted;
}

export function exposeCrowdedBody(box, later) {
  const { x, y, px } = box;
  const strip = Math.min(PICK_STRIP, px);
  const blockers = later.filter((other) => other.y < y + px && y < other.y + other.px).sort((a, b) => a.x - b.x);
  /** @type {number} */
  let start = FIELD.left;
  let best = x;
  let distance = Infinity;
  // A gap can expose either side of the body. Keep its fitted position if a gap already does.
  for (const blocker of [...blockers, { x: FIELD.right, px: 0 }]) {
    const end = Math.min(blocker.x, FIELD.right);
    if (end - start >= strip) {
      const lo = Math.max(FIELD.left, start + strip - px);
      const hi = Math.min(FIELD.right - px, end - strip);
      const candidate = clamp(x, lo, hi);
      if (Math.abs(candidate - x) < distance) {
        best = candidate;
        distance = Math.abs(candidate - x);
      }
      if (distance === 0) return box;
    }
    start = Math.max(start, blocker.x + blocker.px);
  }
  return best === x ? box : rect(best, y, px);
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
