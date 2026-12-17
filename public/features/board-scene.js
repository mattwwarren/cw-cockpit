import { q } from "../core/api.js";
import { projectScene, sceneTarget } from "../lib/board/scene.js";
import { BOARD_HEIGHT, BOARD_WIDTH, boardPoint, boardViewport } from "../lib/board/scene-geometry.js";
import { createBoardArt } from "./board-art.js";
import { paintBoardBodies } from "./board-bodies.js";
import { boardPalette, paintBoardField, paintBoardOverlay } from "./board-layers.js";
import { createBoardSchedule } from "./board-schedule.js";

export function paintBoardScene(ctx, scene, palette, viewport, width, height) {
  const { x, y, scale, deviceScale } = viewport;
  const zoom = scale * deviceScale;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = palette.field;
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.setTransform(zoom, 0, 0, zoom, x * deviceScale, y * deviceScale);
  ctx.beginPath();
  ctx.rect(0, 0, BOARD_WIDTH, BOARD_HEIGHT);
  ctx.clip();
  paintBoardField(ctx, scene, palette);
  paintBoardBodies(ctx, scene, palette);
  paintBoardOverlay(ctx, scene, palette);
  ctx.restore();
}

export function mountBoardScene(canvas, { now, sample, snapshot, canShow, refresh, target, legends }) {
  const ctx = canvas.getContext("2d");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const systemTheme = matchMedia("(prefers-color-scheme: dark)");
  let area = null;
  let viewport = null;
  let lastPaint = null;
  let palette = null;
  let visible = false;
  let needs = Object.freeze([]);

  const schedule = createBoardSchedule({ now, canDraw: () => visible && canShow(), draw });
  const art = createBoardArt({
    query: q,
    changed: schedule.invalidate,
  });

  function draw() {
    const frame = sample();
    if (!frame || !ctx || !area) return Infinity;
    const view = boardViewport(area.width, area.height, window.devicePixelRatio);
    const width = Math.round(area.width * view.deviceScale);
    const height = Math.round(area.height * view.deviceScale);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const motion =
      !reducedMotion.matches &&
      needs.some(({ key, from, to }) => {
        const images = art.lookup(key, from, to)?.images;
        return images?.[from] || images?.[to];
      });
    const list = snapshot();
    const scene = projectScene(frame, {
      art: art.lookup,
      motion,
      background: art.background(),
      gates: Object.freeze(list?._gates ?? []),
      gatesFresh: list?._gateDefaultsAvailable,
    });
    paintBoardScene(ctx, scene, palette, view, width, height);
    viewport = view;
    lastPaint = Object.freeze({
      width: area.width,
      height: area.height,
      placements: scene.placements,
      rosterStrip: scene.rosterStrip,
      tallies: scene.tallies,
    });
    needs = scene.needs;
    art.demand(needs);
    art.setVisible(true);
    legends(scene.legends);
    return scene.next;
  }

  function theme() {
    palette = null;
    if (!visible) return;
    palette = boardPalette(canvas);
    schedule.invalidate();
  }

  function checkVisibility() {
    const show = canShow();
    if (show && !visible) area = canvas.getBoundingClientRect();
    const next = Boolean(show && area?.width > 0 && area.height > 0);
    if (next === visible) return;
    visible = next;
    if (next) {
      palette ??= boardPalette(canvas);
      refresh();
    } else {
      lastPaint = null;
    }
    if (!next) art.setVisible(false);
    schedule.setVisible(next);
  }

  const resize = new ResizeObserver(([entry]) => {
    area = entry.contentRect;
    if (!area.width || !area.height) {
      if (visible) {
        visible = false;
        lastPaint = null;
        art.setVisible(false);
        schedule.setVisible(false);
      }
      return;
    }
    checkVisibility();
    if (visible) schedule.invalidate();
  });
  const themeObserver = new MutationObserver(theme);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  resize.observe(canvas);
  systemTheme.addEventListener("change", theme);
  reducedMotion.addEventListener("change", schedule.invalidate);

  function click(event) {
    if (!visible || !lastPaint) return;
    const bounds = canvas.getBoundingClientRect();
    const point = boardPoint(
      viewport,
      ((event.clientX - bounds.left) * lastPaint.width) / bounds.width,
      ((event.clientY - bounds.top) * lastPaint.height) / bounds.height,
    );
    if (!point) return;
    const hit = sceneTarget(lastPaint, point.x, point.y);
    if (hit) target(hit);
  }

  canvas.addEventListener("click", click);
  return {
    checkVisibility,
    isVisible: () => visible,
    invalidate: schedule.invalidate,
    dispose() {
      resize.disconnect();
      themeObserver.disconnect();
      canvas.removeEventListener("click", click);
      systemTheme.removeEventListener("change", theme);
      reducedMotion.removeEventListener("change", schedule.invalidate);
      schedule.dispose();
      lastPaint = null;
      art.dispose();
    },
  };
}
