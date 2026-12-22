// Light and dark appearance of the pane surfaces and edges (RFC 0002 T2; UX-CONVENTIONS.md "Theme").
// theme.e2e.mjs covers the setting; this file checks what is painted.
//
// Acceptance criteria, in both the light and the dark system scheme:
//  - The terminal's padding ring, its blank cells and the gutter around the pane are the terminal
//    background: no black (or other off-token) frame.
//  - The focused pane's frame and header underline are the accent, and its header is the panel colour,
//    on a terminal pane and on the Squad board's.
//  - The Squad board's surround, canvas edges and letterbox are their own token colours.
//  - A failure lists every off-token computed style and pixel from both themes in one run.
//
// "Off-token" means any channel differs by more than 2 from the one token expected at that point, as
// resolved by the running page.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BAND_BOTTOMS, BAND_TOPS } from "../../public/lib/board/layout.js";
import { BOARD_HEIGHT, BOARD_WIDTH, boardViewport } from "../../public/lib/board/scene-geometry.js";
import { countedCw } from "./board-parity-kit.mjs";
import { openShell, sleep, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */
/** @typedef {Record<string, DOMRect>} Rects */

const TOLERANCE = 2;
const SETTLE_MS = 5_000;
const TOKENS = ["bg", "panel", "accent", "term-bg"];

/** A straight run of CSS pixels, both ends included, that must all show one token. */
const line = (label, token, x1, y1, x2 = x1, y2 = y1) => ({ label, token, x1, y1, x2, y2 });

/** Rects, computed colours and resolved tokens of the active tab's surface. */
const measure = (/** @type {Cockpit} */ c, /** @type {"terminal" | "board"} */ surface) =>
  c.page.evaluate(
    ({ surface, names }) => {
      const probe = document.createElement("i");
      document.body.append(probe);
      const tokens = Object.fromEntries(
        names.map((name) => {
          probe.style.color = `var(--${name})`;
          return [name, getComputedStyle(probe).color];
        }),
      );
      probe.remove();
      const pane = document.querySelector(
        surface === "board" ? ".tabview.active .squad-board" : ".tabview.active .pane",
      );
      const find = (selector) => pane.querySelector(selector);
      const rect = (element) => element.getBoundingClientRect().toJSON();
      const style = (element) => getComputedStyle(element);
      const computed = [
        ["pane border", style(pane).borderTopColor, "accent"],
        ["header background", style(find(".phead")).backgroundColor, "panel"],
        ["header underline", style(find(".phead")).borderBottomColor, "accent"],
      ];
      /** @type {Rects} */
      const rects = { pane: rect(pane), head: rect(find(".phead")), label: rect(find(".plabel")) };
      if (surface === "board") {
        computed.push(["board body background", style(find(".board-body")).backgroundColor, "bg"]);
        rects.body = rect(find(".board-body"));
        rects.canvas = rect(find(".board-canvas"));
      } else {
        computed.push(["viewport background", style(find(".xterm-viewport")).backgroundColor, "term-bg"]);
        rects.host = rect(find(".phost"));
        rects.screen = rect(find(".xterm-screen"));
      }
      return { tokens, computed, rects };
    },
    { surface, names: TOKENS },
  );

/** The frame and header of the focused pane, and the header underline inside the frame. */
function chromeLines(/** @type {Rects} */ { pane, head, label }) {
  const [left, top, right, bottom] = [pane.left, pane.top, pane.right, pane.bottom].map(Math.round);
  const headTop = Math.round(head.top) + 1;
  const underline = Math.round(head.bottom) - 1;
  return [
    line("frame left", "accent", left, top + 2, left, bottom - 3),
    line("frame right", "accent", right - 1, top + 2, right - 1, bottom - 3),
    line("frame bottom", "accent", left + 2, bottom - 1, right - 3, bottom - 1),
    line("header fill", "panel", Math.ceil(label.left), headTop, Math.floor(label.right) - 1, headTop),
    line("header underline", "accent", left + 1, underline, right - 2, underline),
  ];
}

/** The terminal's padding ring, a blank row of cells, and the gutter around the pane. */
function terminalLines(/** @type {Rects} */ { pane, host, screen }) {
  const [left, top, right, bottom] = [host.left, host.top, host.right, host.bottom].map(Math.round);
  const outer = {
    left: Math.round(pane.left) - 2,
    top: Math.round(pane.top) - 2,
    right: Math.round(pane.right) + 1,
    bottom: Math.round(pane.bottom) + 1,
  };
  const blank = Math.floor(screen.bottom) - 2;
  return [
    line("ring top", "term-bg", left + 4, top + 1, right - 5, top + 1),
    line("ring bottom", "term-bg", left + 4, bottom - 2, right - 5, bottom - 2),
    line("ring left", "term-bg", left + 1, top + 4, left + 1, bottom - 5),
    line("ring right", "term-bg", right - 2, top + 4, right - 2, bottom - 5),
    line("blank cells", "term-bg", Math.ceil(screen.left), blank, Math.floor(screen.right) - 1, blank),
    line("gutter top", "term-bg", outer.left + 2, outer.top, outer.right - 2, outer.top),
    line("gutter bottom", "term-bg", outer.left + 2, outer.bottom, outer.right - 2, outer.bottom),
    line("gutter left", "term-bg", outer.left, outer.top + 2, outer.left, outer.bottom - 2),
    line("gutter right", "term-bg", outer.right, outer.top + 2, outer.right, outer.bottom - 2),
  ];
}

/** The board body around the canvas, the canvas's own edges, and its letterbox when there is one. */
function boardLines(/** @type {Rects} */ { canvas }) {
  const view = boardViewport(canvas.width, canvas.height);
  // The CSS pixel holding the middle of a board unit.
  const x = (bx) => Math.floor(canvas.x + view.x + (bx + 0.5) * view.scale);
  const y = (by) => Math.floor(canvas.y + view.y + (by + 0.5) * view.scale);
  const [left, top, right, bottom] = [canvas.left, canvas.top, canvas.right, canvas.bottom].map(Math.round);
  const lines = [
    line("surround left", "bg", left - 2, top, left - 2, bottom - 1),
    line("surround right", "bg", right + 1, top, right + 1, bottom - 1),
    line("surround top", "bg", left, top - 2, right - 1, top - 2),
    line("canvas top", "bg", x(1), y(1), x(BOARD_WIDTH - 2), y(1)),
    line("canvas bottom", "term-bg", x(1), y(BOARD_HEIGHT - 2), x(BOARD_WIDTH - 2), y(BOARD_HEIGHT - 2)),
  ];
  for (let tier = 0; tier < BAND_TOPS.length; tier++) {
    const middle = y(Math.floor((BAND_TOPS[tier] + BAND_BOTTOMS[tier]) / 2));
    lines.push(line(`canvas left edge, tier ${tier}`, "term-bg", x(1), middle));
    lines.push(line(`canvas right edge, tier ${tier}`, tier % 2 ? "panel" : "bg", x(BOARD_WIDTH - 2), middle));
  }
  if (view.x >= 2 || view.y >= 2) {
    lines.push(line("canvas letterbox", "bg", Math.ceil(canvas.left) + 2, Math.ceil(canvas.top) + 2));
  }
  return lines;
}

/** Off-token pixels of a fresh screenshot, at most three per line. */
async function offTokenPixels(/** @type {Cockpit} */ c, lines, tokens) {
  const png = await c.page.screenshot({ scale: "css", animations: "disabled" });
  return c.page.evaluate(
    async ({ png, lines, tokens, tolerance }) => {
      const bytes = Uint8Array.from(atob(png), (character) => character.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }), {
        colorSpaceConversion: "none",
      });
      if (bitmap.width !== innerWidth || bitmap.height !== innerHeight) {
        return [`screenshot is ${bitmap.width}x${bitmap.height}, window is ${innerWidth}x${innerHeight}`];
      }
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      return lines.flatMap(({ label, token, x1, y1, x2, y2 }) => {
        if (x1 < 0 || y1 < 0 || x2 >= bitmap.width || y2 >= bitmap.height || x2 < x1 || y2 < y1) {
          return [`${label}: no pixels to sample from (${x1},${y1}) to (${x2},${y2})`];
        }
        const want = tokens[token].match(/\d+/g).map(Number);
        const found = [];
        for (let y = y1; y <= y2 && found.length < 3; y++) {
          for (let x = x1; x <= x2 && found.length < 3; x++) {
            const at = (y * bitmap.width + x) * 4;
            if (want.some((channel, i) => Math.abs(data[at + i] - channel) > tolerance)) {
              const got = `rgb(${data[at]}, ${data[at + 1]}, ${data[at + 2]})`;
              found.push(`${label} (${x},${y}): ${got}, want --${token} ${tokens[token]}`);
            }
          }
        }
        return found;
      });
    },
    { png: png.toString("base64"), lines, tokens, tolerance: TOLERANCE },
  );
}

/** One look at a surface: every computed style and pixel that is off its token. */
async function inspect(/** @type {Cockpit} */ c, /** @type {"terminal" | "board"} */ surface) {
  const { tokens, computed, rects } = await measure(c, surface);
  const styles = computed
    .filter(([, got, token]) => got !== tokens[token])
    .map(([label, got, token]) => `computed ${label}: ${got}, want --${token} ${tokens[token]}`);
  const lines = [...chromeLines(rects), ...(surface === "board" ? boardLines(rects) : terminalLines(rects))];
  return [...styles, ...(await offTokenPixels(c, lines, tokens))];
}

/** Inspects until clean, to absorb repaint; after SETTLE_MS returns what is still off. */
async function settled(/** @type {Cockpit} */ c, /** @type {"terminal" | "board"} */ surface) {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const mismatches = await inspect(c, surface);
    if (mismatches.length === 0 || Date.now() > deadline) return mismatches;
    await sleep(100);
  }
}

/** Switches to the tab named `name` and waits until its pane is the focused one. */
async function showTab(/** @type {Cockpit} */ c, /** @type {string} */ name, /** @type {string} */ pane) {
  await c.page.locator("#tabs .tab", { hasText: name }).first().click();
  await until(`the ${name} pane to have focus`, () => c.page.locator(`.tabview.active ${pane}.focused`).isVisible());
}

/** The board's canvas must be wholly on screen inside the board body (a banner could push it out). */
const canvasInView = (/** @type {Cockpit} */ c) => {
  let seen = "";
  return until(
    () => `the whole board canvas to be inside the board body: ${seen}`,
    async () => {
      const { body, canvas } = (await measure(c, "board")).rects;
      seen = JSON.stringify({ body, canvas });
      return (
        canvas.width > 0 &&
        canvas.left >= body.left &&
        canvas.top >= body.top &&
        canvas.right <= body.right &&
        canvas.bottom <= body.bottom
      );
    },
  );
};

test("pane surfaces and edges show their token colours in light and dark", async (t) => {
  // An answering, empty cw: a failing one's longer banner pushes the canvas's foot out of view.
  const cw = await countedCw(t);
  const c = await launchCockpit({ workspaceDirs: ["alpha"], stubs: cw.stubs });
  try {
    await openShell(c, "alpha");
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    await c.page.locator(".squad-board canvas").waitFor();

    const failures = [];
    for (const scheme of /** @type {const} */ (["light", "dark"])) {
      await c.page.emulateMedia({ colorScheme: scheme });
      const applied = await c.page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
      assert.equal(applied, scheme, "the page follows the system scheme");

      await showTab(c, "alpha", ".pane");
      const renderer = await c.page.locator(".tabview.active .phost").getAttribute("data-renderer");
      t.diagnostic(`${scheme} terminal data-renderer: ${renderer}`);
      for (const found of await settled(c, "terminal")) failures.push(`${scheme} terminal ${found}`);
      await c.shot(`terminal-${scheme}`);

      await showTab(c, "Squad", ".squad-board");
      // The banner's text changes can move the canvas: sample only the loaded board.
      await c.page.locator(".tabview.active .board-banner", { hasText: "No active tickets." }).waitFor();
      await canvasInView(c);
      for (const found of await settled(c, "board")) failures.push(`${scheme} board ${found}`);
      await c.shot(`board-${scheme}`);
    }
    assert.deepEqual(failures, []);
  } finally {
    await c.close();
  }
});
