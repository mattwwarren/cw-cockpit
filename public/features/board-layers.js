import { STAGE_ORDER } from "../lib/board/evolution.js";
import { BAND_BOTTOMS, BAND_TOPS, FIELD } from "../lib/board/layout.js";
import { BOARD_HEIGHT, BOARD_WIDTH } from "../lib/board/scene-geometry.js";

export const stageLabel = (stage) => (stage ? stage[0].toUpperCase() + stage.slice(1) : "Egg");

export function boardPalette(canvas) {
  const style = getComputedStyle(canvas);
  const read = (name) => style.getPropertyValue(`--${name}`).trim();
  return Object.freeze({
    labelFont: `${read("font-micro")} ${style.fontFamily}`,
    rosterFont: `${read("font-meta")} ${style.fontFamily}`,
    field: read("bg"),
    band: read("panel"),
    substrate: read("term-bg"),
    ink: read("fg"),
    outline: read("line"),
    silhouette: read("accent"),
    flash: read("board-flash"),
    whiteoutFilter: read("board-whiteout-filter"),
    legend: read("warn"),
    content: read("ok"),
    dozing: read("muted"),
    sleeping: read("idle"),
    agitated: read("warn"),
    critical: read("bad"),
  });
}

export function paintBoardField(ctx, scene, palette) {
  ctx.fillStyle = palette.field;
  ctx.fillRect(0, 0, BOARD_WIDTH, BOARD_HEIGHT);
  if (scene.background) ctx.drawImage(scene.background, 0, 0, BOARD_WIDTH, BOARD_HEIGHT);
  ctx.font = palette.labelFont;
  ctx.textBaseline = "middle";
  for (let tier = 0; tier < BAND_TOPS.length; tier++) {
    const top = BAND_TOPS[tier];
    if (!scene.background && tier % 2) {
      ctx.fillStyle = palette.band;
      ctx.fillRect(0, top, BOARD_WIDTH, BAND_BOTTOMS[tier] - top);
    }
    ctx.fillStyle = palette.outline;
    ctx.fillRect(0, top, BOARD_WIDTH, 1);
    ctx.fillStyle = palette.substrate;
    ctx.fillRect(0, top + 1, FIELD.left, BAND_BOTTOMS[tier] - top - 1);
    ctx.fillStyle = palette.ink;
    const stage = STAGE_ORDER[tier];
    ctx.fillText(stageLabel(stage), 3, top + 10, FIELD.left - 6);
    const tally = scene.tallies.find((item) => item.stage === stage);
    if (tally) {
      ctx.fillText(String(tally.count), 3, top + 21);
      ctx.fillRect(3, top + 28, Math.min(FIELD.left - 6, tally.count * 2), 2);
    }
  }
}

export function paintBoardOverlay(ctx, scene, palette) {
  ctx.fillStyle = palette.substrate;
  ctx.fillRect(0, FIELD.bottom, BOARD_WIDTH, BOARD_HEIGHT - FIELD.bottom);
  ctx.font = palette.rosterFont;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const width = (FIELD.right - FIELD.left) / Math.max(1, scene.rosterStrip.length);
  for (const { name, centerX } of scene.rosterStrip) {
    const gate = scene.gates.find((entry) => entry.name === name);
    ctx.fillStyle = palette.ink;
    ctx.fillText(name, centerX, 332, Math.max(1, width - 6));
    ctx.fillText(
      gate
        ? `${gate.attention}${gate.laneCap ? " · Lane cap" : ""}${gate.stale ? " · Stale" : ""}`
        : scene.gatesFresh
          ? "Fine"
          : "Unavailable",
      centerX,
      348,
      Math.max(1, width - 6),
    );
  }
  for (const legend of scene.legends) {
    const x = Math.min(BOARD_WIDTH - 12, Math.max(12, legend.x));
    const y = 31 - 22 * legend.ageFraction;
    ctx.fillStyle = palette.substrate;
    ctx.fillRect(x - 8, y - 7, 16, 14);
    ctx.fillStyle = palette.legend;
    ctx.fillText("♛", x, y);
  }
  for (const spark of scene.interactions) {
    ctx.fillStyle = palette.legend;
    ctx.globalAlpha = Math.sin(Math.PI * spark.progress);
    ctx.fillText("✦", spark.x, spark.y);
    ctx.globalAlpha = 1;
  }
  if (scene.stale) {
    ctx.fillStyle = palette.substrate;
    ctx.fillRect(4, 3, FIELD.left, 15);
    ctx.fillStyle = palette.ink;
    ctx.fillText("Stale", 24, 11);
  }
}
