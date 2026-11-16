// Dragging a pane (by its header) or a tab with a mouse or pen. Drag is one route among several: the
// pane "⋯" menu and the tab context menu (pane-menu.e2e.mjs) reach the same moves from the keyboard.
// These tests use real pointer input (page.mouse), not module calls.
//
// Acceptance criteria:
//  - Pressing a pane header and moving past 6 px starts a drag; a translucent mark shows what a drop
//    would do. Edge of another pane in the same tab: that side splits (the mark is that half). Middle
//    of another pane: swap (the mark is the whole pane). Another tab's button: move into that tab (the
//    mark is the button). Empty tab strip: new tab (the mark is the strip), not offered for a lone pane.
//  - A drop on the dragged pane itself or on its own tab's button does nothing and shows no mark.
//  - Esc during a drag cancels it and the terminal does not get that Esc (a Claude Code pane would be
//    interrupted); outside a drag Esc reaches the terminal. A pointer that reports no button held ends
//    the gesture, so a lost release cannot leave Esc swallowed.
//  - Dragging a tab reorders it inside its own group only.
//  - Pressing in the terminal body, or with touch, never starts a drag; no click follows a drag.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { openShell, until } from "./flows.mjs";
import { focusTerminal, launchCockpit } from "./harness.mjs";
import {
  activeTabIndex,
  callApp,
  groupInfo,
  layoutWrites,
  markPanes,
  paneKeys,
  recordLayoutWrites,
  splitRight,
  stripOrder,
  tabCount,
  tabInfo,
  tabKeys,
} from "./pane-kit.mjs";

/** @type {import("./flows.mjs").Cockpit} */
let c;
beforeEach(async () => {
  c = await launchCockpit({
    workspaceDirs: ["alpha", "beta"],
    launchers: [{ id: "sh", label: "Shell", command: null }],
  });
});
afterEach(async () => {
  await c?.close();
});

const mark = () => c.page.locator(".dropmark");
/** @param {import("playwright-core").Locator} locator */
async function box(locator) {
  const b = await locator.boundingBox();
  assert.ok(b, "element has a box");
  return b;
}
/** @param {{ x: number, y: number, width: number, height: number }} actual @param {{ x: number, y: number, width: number, height: number }} expected @param {string} what */
function assertRect(actual, expected, what) {
  for (const k of /** @type {const} */ (["x", "y", "width", "height"]))
    assert.ok(Math.abs(actual[k] - expected[k]) <= 2, `${what}: ${k} is ${actual[k]}, expected ${expected[k]}`);
}
const pane = (/** @type {number} */ i) => c.page.locator(".tabview.active .pane").nth(i);
/** A point on a pane's header that is not a button. */
async function headPoint(/** @type {number} */ i) {
  const b = await box(pane(i).locator(".phead"));
  return { x: b.x + 12, y: b.y + b.height / 2 };
}
/** The point at fraction (fx, fy) of a box. */
const at = (/** @type {{ x: number, y: number, width: number, height: number }} */ b, fx = 0.5, fy = 0.5) => ({
  x: b.x + b.width * fx,
  y: b.y + b.height * fy,
});
/** Presses at `from` and moves to `to` in steps, leaving the button down. */
async function dragStart(/** @type {{ x: number, y: number }} */ from, /** @type {{ x: number, y: number }} */ to) {
  await c.page.mouse.move(from.x, from.y);
  await c.page.mouse.down();
  await c.page.mouse.move(to.x, to.y, { steps: 8 });
}
async function markShown() {
  await until("the drop mark", async () => (await mark().count()) === 1, 3000);
  return box(mark());
}
const dragging = () => c.page.evaluate(() => document.body.classList.contains("dragging-pane"));

/** A tab of two panes [A, B] with B focused: returns the keys. */
async function splitTab() {
  await openShell(c, "alpha");
  await splitRight(c);
  const keys = await markPanes(c);
  return /** @type {[string, string]} */ (keys);
}

/** Runs `cat -v` in the focused pane, so a stray Esc shows up as ^[ in what it echoes. */
async function runCatV() {
  await c.page.keyboard.type("cat -v\n");
  await new Promise((resolve) => setTimeout(resolve, 600));
}
/**
 * Puts keyboard focus back in the focused pane's terminal. Pressing a header blurs the terminal (the
 * browser's default mousedown action runs after the pane's own focus handler), so a test that wants the
 * keyboard in the terminal during a drag has to put it there, as a user would who keeps the terminal
 * focused another way; Esc must then not leak to it.
 */
const focusTextarea = async () => {
  const focused = await c.page.evaluate(() => {
    const textarea = document.querySelector(".tabview.active .pane.focused textarea");
    if (!(textarea instanceof HTMLTextAreaElement)) return false;
    textarea.focus();
    return document.activeElement === textarea;
  });
  assert.equal(focused, true, "the focused pane terminal textarea has focus before Esc");
};
/** Types `ok` + Enter and returns the terminal text once the echoed line shows. */
async function typeOk() {
  await c.page.keyboard.type("ok\n");
  return c.waitForTerminal(/\bok$/m);
}

test("a header drag to another pane's edge splits that side and marks that half", async () => {
  const [a, b] = await splitTab();
  const target = await box(pane(0));
  await dragStart(await headPoint(1), at(target, 0.08, 0.5));
  assertRect(
    await markShown(),
    { x: target.x, y: target.y, width: target.width / 2, height: target.height },
    "left half",
  );
  assert.equal(await dragging(), true);
  await c.shot("drag-edge");
  await c.page.mouse.up();
  assert.equal(await mark().count(), 0, "the mark is gone after the drop");
  assert.equal(await dragging(), false);
  assert.deepEqual((await tabInfo(c, 0)).keys, [b, a]);
  assert.equal((await tabInfo(c, 0)).focus, b);
});

test("a header drag to the middle of another pane swaps them and marks the whole pane", async () => {
  const [a, b] = await splitTab();
  const target = await box(pane(0));
  await dragStart(await headPoint(1), at(target));
  assertRect(await markShown(), target, "whole pane");
  await c.page.mouse.up();
  assert.deepEqual((await tabInfo(c, 0)).keys, [b, a]);
  assert.equal((await tabInfo(c, 0)).focus, b, "the dragged pane keeps focus");
});

test("Esc cancels a drag and the terminal does not receive that Esc", async () => {
  const [a, b] = await splitTab();
  await runCatV();
  const target = await box(pane(0));
  await dragStart(await headPoint(1), at(target, 0.08, 0.5));
  await markShown();
  await focusTextarea();
  await c.page.keyboard.press("Escape");
  assert.equal(await mark().count(), 0, "the mark is gone");
  assert.equal(await dragging(), false, "the drag class is gone");
  // c4: a cancelled gesture never draws the mark again.
  await c.page.mouse.move(target.x + 10, target.y + 80, { steps: 4 });
  const middle = at(target);
  await c.page.mouse.move(middle.x, middle.y);
  assert.equal(await mark().count(), 0, "no mark after the cancel");
  await c.page.mouse.up();
  assert.deepEqual((await tabInfo(c, 0)).keys, [a, b], "nothing moved");
  await focusTerminal(c.page);
  const screen = await typeOk();
  assert.match(screen, /^ok$/m);
  assert.doesNotMatch(screen, /\^\[/, "the terminal got no Esc");
});

test("Esc with no drag in progress reaches the terminal", async () => {
  await splitTab();
  await runCatV();
  await c.page.keyboard.press("Escape");
  const screen = await typeOk();
  assert.match(screen, /^\^\[ok$/m, "cat -v shows the Esc it was sent");
});

test("a second Esc during a cancelled drag is swallowed too, and Esc after release reaches the terminal", async () => {
  await splitTab();
  await runCatV();
  const target = await box(pane(0));
  await dragStart(await headPoint(1), at(target, 0.08, 0.5));
  await focusTextarea();
  await c.page.keyboard.press("Escape");
  await c.page.keyboard.press("Escape"); // key repeat or a second press, still inside the held gesture
  await c.page.mouse.up();
  await focusTerminal(c.page);
  await c.page.keyboard.press("Escape"); // the gesture is over: this one is the terminal's
  const screen = await typeOk();
  assert.match(screen, /^\^\[ok$/m, "exactly the Esc pressed after release arrived");
  assert.doesNotMatch(screen, /\^\[\^\[/);
});

test("a pointer that reports no button ends the drag, so a lost release cannot swallow Esc", async () => {
  const [a, b] = await splitTab();
  await runCatV();
  const target = await box(pane(0));
  await dragStart(await headPoint(1), at(target, 0.08, 0.5));
  await markShown();
  await c.page.evaluate(() =>
    document.dispatchEvent(new PointerEvent("pointermove", { buttons: 0, clientX: 400, clientY: 300, bubbles: true })),
  );
  assert.equal(await mark().count(), 0);
  assert.equal(await dragging(), false);
  // The release never arrived (the button is still down for Playwright), yet Esc already goes to the terminal.
  await focusTextarea();
  await c.page.keyboard.press("Escape");
  await c.page.mouse.up();
  assert.deepEqual((await tabInfo(c, 0)).keys, [a, b], "nothing moved");
  await focusTextarea(); // not a click: a mouse report right after an Esc would share its line in cat -v
  const screen = await typeOk();
  assert.match(screen, /^\^\[ok$/m, "Esc reached the terminal");
});

/** A point in the strip's empty space (right of the last tab group). */
async function emptyStripPoint() {
  const strip = await box(c.page.locator("#tabs"));
  const last = await box(c.page.locator("#tabs .tabgroup").last());
  const x = (last.x + last.width + strip.x + strip.width) / 2;
  assert.ok(x - (last.x + last.width) > 20, "there is empty strip to drop on");
  return { x, y: strip.y + strip.height / 2 };
}

test("a drop on the empty tab strip makes a new tab, and is not offered for a lone pane", async () => {
  const [a, b] = await splitTab();
  await dragStart(await headPoint(1), await emptyStripPoint());
  assertRect(await markShown(), await box(c.page.locator("#tabs")), "the strip");
  await c.shot("drag-strip");
  await c.page.mouse.up();
  await until("the new tab", async () => (await tabCount(c)) === 2);
  assert.deepEqual((await tabInfo(c, 0)).keys, [a]);
  assert.deepEqual((await tabInfo(c, 1)).keys, [b]);
  // b is now alone in its tab: the strip is no target.
  await recordLayoutWrites(c);
  await dragStart(await headPoint(0), await emptyStripPoint());
  assert.equal(await mark().count(), 0, "no mark for a lone pane over the strip");
  await c.page.mouse.up();
  assert.equal(await tabCount(c), 2);
  assert.deepEqual(await layoutWrites(c), [], "nothing was saved");
});

test("a drop on another tab's button moves the pane into that tab, right of its focused pane", async () => {
  const [a, b] = await splitTab();
  await openShell(c, "alpha");
  const [lone] = await markPanes(c);
  await callApp(c, "features/tabs.js", "activateTab", { tab: 0 });
  const tabBtn = await box(c.page.locator("#tabs .tab").nth(1));
  await dragStart(await headPoint(1), at(tabBtn));
  assertRect(await markShown(), tabBtn, "the tab button");
  await c.page.mouse.up();
  assert.deepEqual((await tabInfo(c, 0)).keys, [a]);
  assert.deepEqual((await tabInfo(c, 1)).keys, [lone, b]);
  assert.equal(await activeTabIndex(c), 1);
});

test("a drop on the pane itself or on its own tab button does nothing and shows no mark", async () => {
  const [a, b] = await splitTab();
  await recordLayoutWrites(c);
  const own = await box(c.page.locator("#tabs .tab").nth(0));
  await dragStart(await headPoint(1), at(own));
  assert.equal(await mark().count(), 0, "no mark over the pane's own tab button");
  await c.page.mouse.up();
  const self = await box(pane(1));
  await dragStart(await headPoint(1), at(self, 0.5, 0.6));
  assert.equal(await mark().count(), 0, "no mark over the dragged pane itself");
  await c.page.mouse.up();
  assert.deepEqual((await tabInfo(c, 0)).keys, [a, b]);
  assert.equal(await tabCount(c), 1);
  assert.deepEqual(await layoutWrites(c), [], "no layout write");
});

/** Three tabs in alpha after one in beta, with every group unfolded. */
async function groupedTabs() {
  await openShell(c, "beta");
  await openShell(c, "alpha");
  await openShell(c, "alpha");
  await until("focus mode to fold beta", async () => (await c.page.locator("#tabs .tabgroup.collapsed").count()) >= 1);
  await c.page.evaluate(() => {
    for (const toggle of document.querySelectorAll("#tabs .tabgroup.collapsed .tabgroup-toggle"))
      if (toggle instanceof HTMLElement) toggle.click();
  });
  return tabKeys(c); // [B1, A1, A2]
}

test("dragging a tab reorders it inside its group and never into another group", async () => {
  const [b1, a1, a2] = await groupedTabs();
  assert.deepEqual(await stripOrder(c), [[b1], [a1, a2]]);
  const second = await box(c.page.locator("#tabs .tab").nth(2));
  const first = await box(c.page.locator("#tabs .tab").nth(1));
  await dragStart(at(first), { x: second.x + second.width * 0.8, y: second.y + second.height / 2 });
  assert.equal(await mark().count(), 1, "the target tab is highlighted");
  await c.page.mouse.up();
  assert.deepEqual(await stripOrder(c), [[b1], [a2, a1]], "A1 moved after A2");
  assert.deepEqual(await tabKeys(c), [b1, a2, a1], "the order is saved in the tab list, other groups untouched");
  // Drag it back over the other group's tab, far left: it stops at the start of its own group.
  const moved = await box(c.page.locator("#tabs .tab").nth(2));
  const other = await box(c.page.locator("#tabs .tab").nth(0));
  await dragStart(at(moved), { x: other.x + 5, y: other.y + other.height / 2 });
  await c.page.mouse.up();
  assert.deepEqual(await stripOrder(c), [[b1], [a1, a2]], "back to the start of its group, not into beta's");
  assert.deepEqual(
    (await groupInfo(c)).map((g) => g.count),
    [1, 2],
  );
});

test("a press and drag that starts in the terminal body moves nothing", async () => {
  const [a, b] = await splitTab();
  const body = await box(pane(1).locator(".pbody"));
  const target = await box(pane(0));
  await dragStart(at(body, 0.5, 0.5), at(target, 0.08, 0.5));
  assert.equal(await mark().count(), 0, "no mark: tmux owns the mouse in the terminal");
  assert.equal(await dragging(), false);
  await c.page.mouse.up();
  assert.deepEqual((await tabInfo(c, 0)).keys, [a, b]);
});

test("no click follows a drag, on the tab or the header", async () => {
  await openShell(c, "alpha");
  await openShell(c, "alpha");
  await openShell(c, "alpha");
  assert.equal(await activeTabIndex(c), 2);
  // A drag that starts and ends on the first tab's button would click it (and activate it).
  const first = await box(c.page.locator("#tabs .tab .tabmain").nth(0));
  await dragStart(
    { x: first.x + 6, y: first.y + first.height / 2 },
    { x: first.x + first.width - 6, y: first.y + first.height / 2 },
  );
  await c.page.mouse.up();
  assert.equal(await activeTabIndex(c), 2, "the tab button did not get a click");
  // The header: count clicks that reach it.
  await c.page.evaluate(() => {
    const head = document.querySelector(".tabview.active .phead");
    const win = /** @type {any} */ (window);
    win.__headClicks = 0;
    head?.addEventListener("click", () => {
      win.__headClicks += 1;
    });
  });
  const head = await headPoint(0);
  await dragStart(head, { x: head.x + 60, y: head.y });
  await c.page.mouse.up();
  assert.equal(
    await c.page.evaluate(() => /** @type {any} */ (window).__headClicks),
    0,
    "the header did not get a click",
  );
});

test("a touch press never starts a drag", async () => {
  const [a, b] = await splitTab();
  const head = await headPoint(1);
  const target = await box(pane(0));
  await c.page.evaluate(
    ({ head, target }) => {
      const el = document.querySelectorAll(".tabview.active .phead")[1];
      const init = { pointerType: "touch", pointerId: 7, isPrimary: true, bubbles: true, cancelable: true };
      el?.dispatchEvent(
        new PointerEvent("pointerdown", { ...init, button: 0, buttons: 1, clientX: head.x, clientY: head.y }),
      );
      for (const f of [0.2, 0.5, 0.9])
        document.dispatchEvent(
          new PointerEvent("pointermove", {
            ...init,
            buttons: 1,
            clientX: target.x + 10 + f * 20,
            clientY: target.y + 100,
          }),
        );
    },
    { head, target },
  );
  assert.equal(await mark().count(), 0);
  assert.equal(await dragging(), false);
  await c.page.evaluate(() =>
    document.dispatchEvent(new PointerEvent("pointerup", { pointerType: "touch", bubbles: true })),
  );
  assert.deepEqual(await paneKeys(c, 0), [a, b]);
});
