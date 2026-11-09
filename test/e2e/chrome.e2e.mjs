// Window chrome and the pane focus indicator (UX-CONVENTIONS.md "Window chrome", "Panes").
//
// Acceptance criteria:
//  - The one top row ends with app-drawn Minimize, Maximize/Restore and Close buttons: real
//    <button>s with accessible names, at least 46px wide and the row's height, not part of the
//    drag region, with a visible keyboard focus ring. Close turns --bad on hover.
//  - Maximize and Restore act on the real window, and the button's name follows the window state.
//  - Minimize minimizes; Close closes the window and the app quits.
//  - The controls exist only in the desktop window (not in the browser/phone UI).
//  - Double-clicking an empty part of the drag region maximizes/restores; elsewhere it does not.
//    (Sent as real X11 input: CDP mouse events never reach a window's app-region handling.)
//  - The pane focus indicator never paints over the terminal, and the terminal's last row is
//    fully visible, at every window height. Claude Code's status line lives on the last rows.
//
// Not verifiable here (Xvfb + icewm only): drag-resize from the window edges of a frameless
// window on GNOME/KDE, macOS traffic lights.

import assert from "node:assert/strict";
import { dirname } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { sleep, until, waitForPrompt } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { pagePointOnScreen, xClick } from "./x-input.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const MARKER = "LAST-ROW-MARKER";
const FILL = `clear; for i in $(seq 1 200); do echo "line $i"; done; printf '${MARKER}'`;
// Window content heights to sweep: spans more than one terminal row height (about 18px), so every
// remainder of (available height / row height) is hit.
const HEIGHTS = [700, 703, 706, 709, 712, 715, 718, 721];
const WIDTH = 1180;
const EPSILON = 0.01;

// Wait for something that must NOT happen (a double-click on the page body maximizing the window):
// the window manager answers within a few frames, so this is generous without being slow.
const NO_MAXIMIZE_WAIT_MS = 700;
const DRAG_REGION_SPOT = { x: 700, y: 16 }; // an empty spot of the top row

/** @type {Cockpit} */
let c;
/** @type {{ width: number, height: number }} */
let baseSize;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"] });
  baseSize = await c.app.evaluate(({ BrowserWindow }) => {
    const [width = 0, height = 0] = BrowserWindow.getAllWindows()[0].getContentSize();
    return { width, height };
  });
});
after(async () => {
  await c?.close();
});

const button = (/** @type {string} */ name) => c.page.locator("#desktopmenubar").getByRole("button", { name });
const isMaximized = () => c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized());
const isMinimized = () => c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized());

// Every test starts from the same window: neither maximized nor minimized, at its launch size, so
// no test depends on how the one before it left the window.
beforeEach(async () => {
  await c.app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win.isMinimized()) win.restore();
    if (win.isMaximized()) win.unmaximize();
    win.setContentSize(size.width, size.height);
  }, baseSize);
  await until("the window to be restored", async () => !(await isMaximized()) && !(await isMinimized()));
  await button("Maximize").waitFor(); // the button's label has followed the window's state
});

test("window controls are named buttons in the top row, sized, not draggable, with a focus ring", async () => {
  for (const name of ["Minimize", "Maximize", "Close"]) await button(name).waitFor();
  // The buttons fill the row's content box: its 1px bottom border is outside it, so compare with
  // clientHeight (padding box), not getBoundingClientRect (border box).
  const row = await c.page.evaluate(() => document.getElementById("desktopmenubar")?.clientHeight);
  for (const name of ["Minimize", "Maximize", "Close"]) {
    const facts = await button(name).evaluate((b) => {
      const rect = b.getBoundingClientRect();
      return {
        tag: b.tagName,
        width: rect.width,
        height: rect.height,
        region: getComputedStyle(b).getPropertyValue("-webkit-app-region"),
        right: rect.right,
      };
    });
    assert.equal(facts.tag, "BUTTON");
    assert.ok(facts.width >= 46, `${name} is ${facts.width}px wide, want >= 46`);
    assert.ok(Math.abs(facts.height - (row ?? 0)) < 1, `${name} is ${facts.height}px tall, the row is ${row}px`);
    assert.equal(facts.region, "no-drag", `${name} must not be part of the drag region`);
  }
  // Close is the right-most control, Minimize the left-most.
  const rights = await Promise.all(
    ["Minimize", "Maximize", "Close"].map((n) => button(n).evaluate((b) => b.getBoundingClientRect().right)),
  );
  assert.ok(rights[0] < rights[1] && rights[1] < rights[2], `order is Minimize, Maximize, Close: ${rights}`);

  // Keyboard route: Tab from the last menu button reaches Minimize and shows a focus ring.
  await c.page.locator("#desktopmenubar [data-menu='Help']").focus();
  await c.page.keyboard.press("Tab");
  assert.equal(await c.page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Minimize");
  const ring = await button("Minimize").evaluate((b) => {
    const cs = getComputedStyle(b);
    return { style: cs.outlineStyle, width: Number.parseFloat(cs.outlineWidth) };
  });
  assert.ok(ring.style !== "none" && ring.width >= 1.5, `Minimize shows no focus ring: ${JSON.stringify(ring)}`);

  // Close hovers --bad with --on-accent text.
  await button("Close").hover();
  const [hover, want] = await c.page.evaluate(() => {
    const probe = document.createElement("i");
    probe.style.cssText = "background: var(--bad); color: var(--on-accent)";
    document.body.append(probe);
    const wantStyle = getComputedStyle(probe);
    const want = { background: wantStyle.backgroundColor, color: wantStyle.color };
    probe.remove();
    const cs = getComputedStyle(
      /** @type {Element} */ (document.querySelector("#desktopmenubar [aria-label='Close']")),
    );
    return [{ background: cs.backgroundColor, color: cs.color }, want];
  });
  assert.deepEqual(hover, want, "Close hover must be --bad with --on-accent text");

  await c.page.mouse.move(600, 400);
  await c.page.locator("#desktopmenubar [data-menu='Help']").focus();
  await c.page.keyboard.press("Tab");
  const shotPath = await c.shot("window-controls");
  const width = await c.page.evaluate(() => innerWidth);
  await c.page.screenshot({ path: `${dirname(shotPath)}/title-row.png`, clip: { x: 0, y: 0, width, height: 40 } });
  // The same row at rest (nothing hovered or focused), the way it looks most of the time.
  await c.page.locator("#treelist").click();
  await c.page.screenshot({ path: `${dirname(shotPath)}/title-row-rest.png`, clip: { x: 0, y: 0, width, height: 40 } });
  await assertAccessible(c.page, "window-controls", { within: "#desktopmenubar" });
});

test("controls exist only in the desktop window, not in the browser UI", async () => {
  const visible = () => button("Close").isVisible();
  assert.equal(await visible(), true);
  await c.page.evaluate(() => document.body.classList.remove("desktop-menus"));
  assert.equal(await visible(), false, "window controls must hide when the desktop chrome is off");
  await c.page.evaluate(() => document.body.classList.add("desktop-menus"));
  assert.equal(await visible(), true);
});

test("Maximize and Restore act on the real window and the button follows its state", async () => {
  assert.equal(await isMaximized(), false);
  await button("Maximize").click();
  await until("the window to maximize", isMaximized);
  await button("Restore").waitFor();
  assert.equal(await button("Maximize").count(), 0, "the Maximize button is now Restore");
  await c.shot("maximized");
  await button("Restore").click();
  await until("the window to restore", async () => !(await isMaximized()));
  await button("Maximize").waitFor();

  // The Enter key works too (a keyboard route for every action), and state set from outside (the
  // window manager, a shortcut) is reflected: maximize from main, the label changes.
  await button("Maximize").focus();
  await c.page.keyboard.press("Enter");
  await until("Enter on Maximize to maximize", isMaximized);
  await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].unmaximize());
  await button("Maximize").waitFor();
  assert.equal(await isMaximized(), false);
});

test("double-clicking the drag region toggles maximize; double-clicking elsewhere does not", async () => {
  // An empty spot of the top row: the menu buttons sit left, the window buttons right.
  const { x, y } = DRAG_REGION_SPOT;
  assert.equal(await c.page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.id, [x, y]), "desktopmenubar");

  const elsewhere = await pagePointOnScreen(c.app, { x: 700, y: 500 });
  xClick({ ...elsewhere, clicks: 2 });
  await sleep(NO_MAXIMIZE_WAIT_MS);
  assert.equal(await isMaximized(), false, "a double-click on the page body must not maximize");

  const spot = await pagePointOnScreen(c.app, { x, y });
  xClick({ ...spot, clicks: 2 });
  await until("double-click on the drag region to maximize", isMaximized);
  await button("Restore").waitFor();
  // The next pair goes elsewhere on the row: a second pair at the same point inside the double-click
  // interval would be read as a triple click. (No waiting out the interval.)
  const nextSpot = await pagePointOnScreen(c.app, { x: x + 120, y });
  xClick({ ...nextSpot, clicks: 2 });
  await until("double-click on the drag region to restore", async () => !(await isMaximized()));
  await button("Maximize").waitFor();
});

/** Types the fill command into the focused terminal and waits for the marker on the last row. */
async function fillTerminal() {
  await c.page.keyboard.type(`${FILL}\n`);
  await until(
    `${MARKER} on the terminal's last row`,
    () =>
      c.page.evaluate(
        (marker) =>
          document.querySelector(".tabview.active .xterm-rows > div:last-child")?.textContent?.includes(marker) ??
          false,
        MARKER,
      ),
    15_000,
  );
}

/** Waits until the pane's terminal geometry stops changing (resize observer + fit + redraw). */
async function settled() {
  const read = () =>
    c.page.evaluate(() => {
      const screen = document.querySelector(".tabview.active .xterm-screen")?.getBoundingClientRect();
      return `${screen?.height}x${screen?.width}`;
    });
  let previous = "";
  for (let i = 0; i < 40; i++) {
    const now = await read();
    if (now === previous) return;
    previous = now;
    await sleep(250);
  }
  throw new Error("terminal geometry never settled");
}

/**
 * What the page paints over the terminal, and where its last row sits, for the focused pane.
 * Painted focus indicators (outline, box-shadow, border) are rings; a ring "hits" the terminal
 * when it intersects the .xterm-screen rect without that rect lying wholly inside the ring's hole.
 */
function measureFocusedPane() {
  return c.page.evaluate(() => {
    /** @typedef {{l: number, t: number, r: number, b: number}} Box */
    const box = (/** @type {DOMRect} */ r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom });
    const grow = (/** @type {Box} */ q, /** @type {number} */ by) => ({
      l: q.l - by,
      t: q.t - by,
      r: q.r + by,
      b: q.b + by,
    });
    const overlaps = (/** @type {Box} */ p, /** @type {Box} */ q) => p.l < q.r && p.r > q.l && p.t < q.b && p.b > q.t;
    const contains = (/** @type {Box} */ outer, /** @type {Box} */ q) =>
      outer.l <= q.l && outer.r >= q.r && outer.t <= q.t && outer.b >= q.b && outer.r > outer.l && outer.b > outer.t;
    const num = (/** @type {string} */ v) => Number.parseFloat(v) || 0;

    const pane = /** @type {HTMLElement} */ (document.querySelector(".tabview.active .pane.focused"));
    const screen = box(/** @type {Element} */ (pane.querySelector(".xterm-screen")).getBoundingClientRect());
    /** @type {string[]} */
    const hits = [];
    /** @type {string[]} */
    const seen = [];
    /** @param {Element} e @param {string} kind @param {Box} outer @param {Box} hole */
    const ring = (e, kind, outer, hole) => {
      const label = `${e.tagName.toLowerCase()}.${e.className || "-"} ${kind}`;
      seen.push(label);
      if (overlaps(outer, screen) && !contains(hole, screen)) hits.push(label);
    };
    for (const e of [pane, ...pane.querySelectorAll("*")]) {
      const cs = getComputedStyle(e);
      const rect = box(e.getBoundingClientRect());
      if (cs.display === "none") continue;
      if (cs.outlineStyle !== "none" && num(cs.outlineWidth) > 0) {
        const offset = num(cs.outlineOffset);
        ring(e, "outline", grow(rect, offset + num(cs.outlineWidth)), grow(rect, offset));
      }
      if (cs.boxShadow !== "none") {
        // Computed form: "rgb(..) <x> <y> <blur> <spread> [inset]", comma separated per shadow.
        for (const shadow of cs.boxShadow.split(/,(?![^(]*\))/)) {
          const nums = (shadow.replace(/rgba?\([^)]*\)/g, "").match(/-?[\d.]+px/g) ?? []).map(num);
          const [, , blur = 0, spread = 0] = nums;
          const inset = /\binset\b/.test(shadow);
          if (inset) {
            const padBox = {
              l: rect.l + num(cs.borderLeftWidth),
              t: rect.t + num(cs.borderTopWidth),
              r: rect.r - num(cs.borderRightWidth),
              b: rect.b - num(cs.borderBottomWidth),
            };
            ring(e, "inset box-shadow", padBox, grow(padBox, -(spread + blur)));
          } else ring(e, "box-shadow", grow(rect, spread + blur), rect);
        }
      }
      if (num(cs.borderTopWidth) + num(cs.borderBottomWidth) + num(cs.borderLeftWidth) + num(cs.borderRightWidth) > 0) {
        const hole = {
          l: rect.l + num(cs.borderLeftWidth),
          t: rect.t + num(cs.borderTopWidth),
          r: rect.r - num(cs.borderRightWidth),
          b: rect.b - num(cs.borderBottomWidth),
        };
        ring(e, "border", rect, hole);
      }
    }

    const host = /** @type {HTMLElement} */ (pane.querySelector(".phost"));
    const term = /** @type {HTMLElement} */ (pane.querySelector(".xterm"));
    const hostStyle = getComputedStyle(host);
    const termStyle = getComputedStyle(term);
    const hostRect = host.getBoundingClientRect();
    const rows = [...pane.querySelectorAll(".xterm-rows > div")];
    const last = /** @type {Element} */ (rows.at(-1)).getBoundingClientRect();
    return {
      hits,
      seen,
      lastRowBottom: last.bottom,
      // The terminal's own box: the phost minus its border, its padding and the .xterm padding.
      innerBottom:
        hostRect.bottom -
        num(hostStyle.borderBottomWidth) -
        num(hostStyle.paddingBottom) -
        num(termStyle.paddingBottom),
      hostBottom: hostRect.bottom,
      lastRowText: rows.at(-1)?.textContent ?? "",
      screenBottom: screen.b,
    };
  });
}

test("the focus indicator stays off the terminal and its last row is fully visible at every window height", async () => {
  await c.page.locator("#treelist .noderow", { hasText: "alpha" }).locator(".node").dblclick();
  await c.page.locator(".tabview.active .pane.focused .xterm").first().waitFor();
  await waitForPrompt(c); // typing before the socket opens is dropped
  await c.page.locator(".tabview.active .pane.focused .xterm").first().click();
  await until("the focused pane's terminal to hold keyboard focus", () =>
    c.page.evaluate(
      () => document.activeElement?.matches(".tabview.active .pane.focused .xterm-helper-textarea") ?? false,
    ),
  );

  const failures = [];
  for (const height of HEIGHTS) {
    await c.app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
      [WIDTH, height],
    );
    await settled();
    await c.page.locator(".tabview.active .pane.focused .xterm").first().click();
    await fillTerminal();
    await settled();
    const m = await measureFocusedPane();
    const note = `height ${height}`;
    if (m.hits.length > 0) failures.push(`${note}: painted over the terminal: ${m.hits.join("; ")}`);
    if (m.lastRowBottom > m.innerBottom + EPSILON)
      failures.push(
        `${note}: last row bottom ${m.lastRowBottom.toFixed(2)} is past the terminal's inner bottom ${m.innerBottom.toFixed(2)} (phost bottom ${m.hostBottom.toFixed(2)})`,
      );
    if (!m.lastRowText.includes(MARKER)) failures.push(`${note}: last row reads ${JSON.stringify(m.lastRowText)}`);
    if (height === HEIGHTS[0]) await c.shot("focused-pane");
  }
  assert.deepEqual(failures, [], failures.join("\n"));
});

test("Minimize minimizes the window", async () => {
  await button("Minimize").click();
  await until("the window to minimize", isMinimized);
  await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
  await until("the window to come back", async () => !(await isMinimized()));
});

test("Close closes the window and the app quits", async () => {
  // Its own app: closing the shared one would end every test after it.
  const own = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    const quit = new Promise((resolve) => own.app.process().once("exit", resolve));
    await own.page.locator("#desktopmenubar").getByRole("button", { name: "Close" }).click();
    await Promise.race([quit, sleep(10_000).then(() => Promise.reject(new Error("app did not quit after Close")))]);
  } finally {
    await own.close();
  }
});
