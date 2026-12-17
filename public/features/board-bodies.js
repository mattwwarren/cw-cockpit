import { MOMENT_KIND } from "../lib/board/moment-model.js";

function silhouette(ctx, { x, y, px }, egg, palette, whiteout) {
  ctx.beginPath();
  ctx.ellipse(x + px / 2, y + px / 2, px * (egg ? 0.32 : 0.42), px * 0.42, 0, 0, 2 * Math.PI);
  ctx.fillStyle = whiteout ? palette.flash : palette.silhouette;
  ctx.fill();
  ctx.strokeStyle = palette.ink;
  ctx.stroke();
}

function image(ctx, handle, box, egg, palette, whiteout = false) {
  if (!handle || egg) return silhouette(ctx, box, egg, palette, whiteout);
  const { x, y, px } = box;
  if (whiteout) ctx.filter = palette.whiteoutFilter;
  ctx.drawImage(handle, x, y, px, px);
  if (whiteout) ctx.filter = "none";
}

function outline(ctx, box, color) {
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.roundRect(box.x + 0.5, box.y + 0.5, box.px - 1, box.px - 1, Math.min(5, box.px / 3));
  ctx.stroke();
}

export function paintBoardBodies(ctx, scene, palette) {
  for (const body of scene.bodies) {
    const { rect, fromImage, toImage, reveal, flash, ghost, pips, ringFrom, ringTo, ringMix, ringBurst } = body;
    if (rect.px < 2) continue;
    const from = palette[ringFrom] ?? palette.outline;
    const to = palette[ringTo] ?? from;
    const ring = ringMix >= 1 ? to : `color-mix(in srgb, ${from} ${100 * (1 - ringMix)}%, ${to})`;
    const sinking = body.kind === MOMENT_KIND.SINK;
    ctx.save();
    if (sinking) ctx.globalAlpha = reveal;
    image(ctx, fromImage, rect, body.egg, palette, body.cocoon);
    if (fromImage !== toImage && reveal > 0 && !sinking) {
      ctx.globalAlpha = reveal;
      image(ctx, toImage, rect, body.egg, palette);
      ctx.globalAlpha = 1;
    }
    if (flash) {
      ctx.globalAlpha = flash;
      image(ctx, toImage ?? fromImage, rect, body.egg, palette, true);
      ctx.globalAlpha = 1;
    }
    ctx.lineWidth = 1;
    const extra = Math.round(rect.px * ringBurst);
    outline(ctx, { x: rect.x - extra / 2, y: rect.y - extra / 2, px: rect.px + extra }, ring);
    if (ghost) {
      ctx.setLineDash([2, 2]);
      outline(ctx, ghost, palette.outline);
    }
    for (const pip of pips) {
      ctx.fillStyle = palette.substrate;
      ctx.fillRect(pip.x - 1, pip.y - 1, pip.px + 2, pip.px + 2);
      ctx.fillStyle = palette.ink;
      ctx.fillRect(pip.x, pip.y, pip.px, pip.px);
    }
    ctx.restore();
  }
}
