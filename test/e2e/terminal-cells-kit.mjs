// Terminal-cell helpers for e2e tests that click or drag inside a terminal: where a cell is on the
// page, where a marker is on the screen, and a stub for shell.openExternal that records URLs.
// Shared by terminal-mouse.e2e.mjs, font-late.e2e.mjs and the preview e2e files; defines nothing else.

import assert from "node:assert/strict";
import { sessionOf } from "./flows.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

/** Page coordinates of the centre of cell (col, row) in the focused pane. */
export async function cellCentre(/** @type {Cockpit} */ c, /** @type {number} */ col, /** @type {number} */ row) {
  const [cols, rows] = c
    .tmux(["display", "-p", "-t", sessionOf(c), "#{pane_width} #{pane_height}"])
    .trim()
    .split(" ");
  const box = await c.page.locator(".tabview.active .pane.focused .xterm-screen").first().boundingBox();
  assert.ok(box, "the focused pane has no terminal screen");
  const w = box.width / Number(cols);
  const h = box.height / Number(rows);
  return { x: box.x + (col + 0.5) * w, y: box.y + (row + 0.5) * h };
}

/** Row and column where `marker` is drawn on the visible screen, looked up in tmux. */
export function find(/** @type {Cockpit} */ c, /** @type {string} */ marker) {
  const lines = c.tmux(["capture-pane", "-p", "-t", sessionOf(c)]).split("\n");
  // The command line echoes the marker too; the output line is the one that is only the marker.
  const row = lines.findIndex((line) => line.trimEnd() === marker);
  assert.ok(row >= 0, `marker ${marker} not on screen:\n${lines.join("\n")}`);
  return { row, col: 0 };
}

/**
 * Replaces shell.openExternal in the app with a recorder. Returns an accessor for the URLs it was
 * asked to open, in order.
 * @param {Cockpit} c
 */
export async function stubOpenExternal(c) {
  await c.app.evaluate(({ shell }) => {
    const opened = /** @type {string[]} */ ([]);
    /** @type {any} */ (globalThis).__opened = opened;
    shell.openExternal = async (url) => void opened.push(url);
  });
  return () => c.app.evaluate(() => /** @type {any} */ (globalThis).__opened.slice());
}
