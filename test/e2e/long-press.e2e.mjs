// Touch long-press opens the launcher menu (UX-CONVENTIONS.md "Panes" / "Workspace tree").
//
// Acceptance criteria:
//  - Holding a touch on a workspace tree row for LONG_PRESS_MS opens the launcher menu for that row.
//  - Holding a touch on a pane's split button opens the launcher menu to choose a launcher, and the
//    release that follows does not also split.
//  - A touch released before LONG_PRESS_MS does nothing; mouse input never long-presses.
//
// Playwright cannot produce touch pointers in the desktop window, so the pointer events are dispatched
// in the page; the timing is the real thing.

import assert from "node:assert/strict";
import { test } from "node:test";
import { LONG_PRESS_MS } from "../../public/core/long-press.js";
import { openShell, sleep, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const NOT_YET_MS = 150;
const AFTER_MS = LONG_PRESS_MS + 250;

/** Dispatches one pointer event of `type` at the element matching `selector`. */
const pointer = (
  /** @type {Cockpit} */ c,
  /** @type {string} */ selector,
  /** @type {string} */ type,
  /** @type {string} */ pointerType,
) =>
  c.page.evaluate(
    ([sel, kind, pType]) => {
      const target = document.querySelector(sel);
      if (!target) throw new Error(`no ${sel}`);
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(
        new PointerEvent(kind ?? "", {
          bubbles: true,
          pointerType: pType ?? "mouse",
          clientX: rect.left + 5,
          clientY: rect.top + 5,
        }),
      );
    },
    [selector, type, pointerType],
  );

const menuShown = (/** @type {Cockpit} */ c) => c.page.evaluate(() => !document.getElementById("menu")?.hidden);

test("a held touch opens the launcher menu from the tree and from a split button; a short or mouse press does not", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    const row = "#treelist .noderow .node";
    await c.page.locator(row).first().waitFor();

    // Released early, or not a touch: nothing.
    await pointer(c, row, "pointerdown", "touch");
    await sleep(NOT_YET_MS);
    await pointer(c, row, "pointerup", "touch");
    await pointer(c, row, "pointerdown", "mouse");
    await sleep(AFTER_MS);
    assert.equal(await menuShown(c), false, "a short touch or a mouse press must not open the menu");

    // Held: the menu opens.
    await pointer(c, row, "pointerdown", "touch");
    await until("the launcher menu to open after a long press on a tree row", () => menuShown(c));
    await pointer(c, row, "pointerup", "touch");
    await c.page.keyboard.press("Escape");
    await until("the menu to close", async () => !(await menuShown(c)));

    // The split button of a pane.
    await openShell(c, "alpha");
    const split = ".tabview.active .pane.focused .splitbtn";
    const panesBefore = await c.page.locator(".tabview.active .pane").count();
    await pointer(c, split, "pointerdown", "touch");
    await until("the launcher menu to open after a long press on a split button", () => menuShown(c));
    await pointer(c, split, "pointerup", "touch");
    await c.page.keyboard.press("Escape");
    await c.page.locator(split).first().dispatchEvent("click"); // the click after a long press is swallowed
    await sleep(NOT_YET_MS);
    assert.equal(await c.page.locator(".tabview.active .pane").count(), panesBefore, "the release must not also split");
  } finally {
    await c.close();
  }
});
