import { q } from "../core/api.js";
import { createArtBook } from "../lib/board/art-book.js";
import { projectScene, sceneTarget } from "../lib/board/scene.js";
import { BOARD_HEIGHT, BOARD_WIDTH, boardPoint, boardViewport } from "../lib/board/scene-geometry.js";
import { createBoardArt } from "./board-art.js";
import { createArtDemand, eligibleArtRows } from "./board-art-demand.js";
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

  let prepared = null;
  const book = createArtBook();
  const schedule = createBoardSchedule({ now, canDraw: () => visible && canShow(), prepare, draw });
  const art = createBoardArt({
    query: q,
    changed: schedule.invalidate,
    staged: book.stage,
  });
  const lease = createArtDemand({ now, query: q, capture: art.captureReady, changed: schedule.invalidate });

  function syncRoster(frame) {
    const rows = visible && art.configured() ? eligibleArtRows(frame) : [];
    art.setRoster(rows, book.retained());
    if (!rows.length) lease.service(false);
    return rows.length > 0;
  }

  function prepare() {
    const frame = sample();
    if (!frame || !ctx || !area) return Infinity;
    book.service(frame);
    const eligible = syncRoster(frame);
    const lookup = (key, from, to) => art.lookup(key, from, to, book.read(key, frame.now));
    const motion =
      !reducedMotion.matches &&
      (book.hasBound() ||
        needs.some(({ key, from, to }) => {
          const images = lookup(key, from, to)?.images;
          return images?.[from] || images?.[to];
        }));
    const list = snapshot();
    prepared = projectScene(frame, {
      art: lookup,
      motion,
      background: art.background(),
      gates: Object.freeze(list?._gates ?? []),
      gatesFresh: list?._gateDefaultsAvailable,
    });
    needs = prepared.needs;
    art.demand(needs.map((need) => ({ ...need, base: book.needsBase(need.key) })));
    return Math.min(lease.service(eligible), book.deadline(frame));
  }

  function draw() {
    const scene = prepared;
    if (!scene || !ctx || !area) return Infinity;
    const view = boardViewport(area.width, area.height, window.devicePixelRatio);
    const width = Math.round(area.width * view.deviceScale);
    const height = Math.round(area.height * view.deviceScale);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    paintBoardScene(ctx, scene, palette, view, width, height);
    viewport = view;
    lastPaint = Object.freeze({
      width: area.width,
      height: area.height,
      placements: scene.placements,
      rosterStrip: scene.rosterStrip,
      tallies: scene.tallies,
    });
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
    art.setVisible(next);
    if (!next) lease.service(false);
    schedule.setVisible(next);
  }

  const resize = new ResizeObserver(([entry]) => {
    area = entry.contentRect;
    if (!area.width || !area.height) {
      if (visible) {
        visible = false;
        lastPaint = null;
        art.setVisible(false);
        lease.service(false);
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
    advance(result) {
      book.advance(result, reducedMotion.matches);
      syncRoster(result.frame);
      schedule.invalidate();
    },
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
      lease.service(false);
      art.dispose();
    },
  };
}
