// Tab strip: overflow, middle-click close and manual group folding (UX-CONVENTIONS.md "Tabs").
//
// Acceptance criteria:
//  - With more tabs than fit, the window itself never scrolls sideways.
//  - With more tabs than fit, no scrollbar is drawn; "Scroll tabs left/right" buttons appear,
//    the left one is disabled at the start and the right one at the end.
//  - Clicking an arrow and turning the mouse wheel over the strip scroll it sideways.
//  - Ctrl+1 and Ctrl+9 bring the first / last tab into the strip's visible area.
//  - Middle-clicking a tab closes it.
//  - Groups fold only by hand: opening tabs, Ctrl+Tab, Ctrl+1..9 and clicks never fold a group; a
//    group folded with its button stays folded until a switch lands on one of its tabs (it unfolds
//    so the selection is visible) or the operator unfolds it. The fold state survives a reload.
//  - An overflowing strip, arrows included (one disabled, one enabled), passes the axe scan.

import assert from "node:assert/strict";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, sleep, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { callApp } from "./pane-kit.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

// Folding is synchronous, so most checks run right after the action. The checks that prove
// nothing folds *on its own* also wait this long first: a timer-based fold (the old focus mode
// used 400 ms) would have to fire inside it to go unseen. A fixed wait is only ever used for
// such negative assertions; everything that should happen is awaited.
const NOTHING_FOLDS_WAIT_MS = 1000;

/** Workspace directories (last path segment) whose group is currently unfolded. */
const openGroups = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() =>
    [...document.querySelectorAll("#tabs .tabgroup:not(.collapsed) .tabgroup-toggle")]
      .map((b) => b.getAttribute("title")?.split("/").pop() ?? "")
      .sort(),
  );

const strip = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() => {
    const tabs = /** @type {HTMLElement} */ (document.getElementById("tabs"));
    return { left: tabs.scrollLeft, scrollWidth: tabs.scrollWidth, clientWidth: tabs.clientWidth };
  });

/** Whether the tab at strip position `index` lies inside the strip's visible rectangle. */
const tabInView = (/** @type {Cockpit} */ c, /** @type {number} */ index) =>
  c.page.evaluate((i) => {
    const box = document.querySelectorAll("#tabs .tab")[i]?.getBoundingClientRect();
    const view = document.getElementById("tabs")?.getBoundingClientRect();
    return !!box && !!view && box.left >= view.left - 1 && box.right <= view.right + 1;
  }, index);

// tab-overflow.js updates the arrows in the frame after a scroll: two frames later they are current.
// Deliberately not a long poll: the app's polls also re-run the update and would hide a lost scroll handler.
const framesSettled = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))),
  );

test("overflowing tabs: arrows, wheel, Ctrl+1 / Ctrl+9 and middle-click", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a", "ws-b", "ws-c"] });
  try {
    for (let i = 0; i < 12; i++) await openShell(c, ["ws-a", "ws-b", "ws-c"][i % 3] ?? "ws-a");
    const left = c.page.getByRole("button", { name: "Scroll tabs left" });
    const right = c.page.getByRole("button", { name: "Scroll tabs right" });

    assert.ok((await strip(c)).scrollWidth > (await strip(c)).clientWidth, "12 tabs must overflow a 1280px window");
    assert.equal(
      await c.page.evaluate(() => {
        const tabs = /** @type {HTMLElement} */ (document.getElementById("tabs"));
        return tabs.offsetHeight - tabs.clientHeight + (tabs.offsetWidth - tabs.clientWidth);
      }),
      0,
      "the strip draws no scrollbar",
    );
    assert.equal(
      await c.page.evaluate(() => {
        const page = /** @type {Element} */ (document.scrollingElement);
        return page.scrollWidth - page.clientWidth;
      }),
      0,
      "the strip's overflow stays inside the strip: the window has nothing to scroll sideways",
    );
    await framesSettled(c);
    assert.ok(await left.isEnabled(), "precondition: the strip starts scrolled");
    await c.page.evaluate(() => {
      /** @type {HTMLElement} */ (document.getElementById("tabs")).scrollLeft = 0;
    });
    await framesSettled(c);
    await left.waitFor({ state: "visible" });
    await right.waitFor({ state: "visible" });
    assert.ok(await left.isDisabled(), "left arrow is disabled at the start");
    assert.ok(await right.isEnabled(), "right arrow is enabled at the start");
    for (const arrow of [left, right]) {
      const box = await arrow.boundingBox();
      assert.ok(box && box.width >= 24 && box.height >= 24, "arrow targets are at least 24x24");
    }
    await c.shot("overflow-start");
    // The whole page with an overflowing strip: arrows (left disabled, right enabled) and every tab.
    await assertAccessible(c.page, "tabs-overflowing");

    await right.click();
    await until("the right arrow to scroll the strip", async () => (await strip(c)).left > 100);
    await framesSettled(c);
    assert.ok(await left.isEnabled(), "left arrow enables once scrolled");
    await left.click();
    await until("the left arrow to scroll back to the start", async () => (await strip(c)).left === 0);
    await framesSettled(c);
    assert.ok(await left.isDisabled(), "left arrow disables again at the start");

    const before = (await strip(c)).left;
    const box = await c.page.locator("#tabs").boundingBox();
    assert.ok(box);
    await c.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await c.page.mouse.wheel(0, 200);
    await until("a vertical wheel over the strip to scroll it sideways", async () => (await strip(c)).left > before);

    // Click the arrow until it disables (the scroll is animated; a click on an already-disabled arrow is a no-op).
    await until(
      "the right arrow to scroll the strip to its end",
      async () => {
        if (await right.isDisabled()) return true;
        await right.evaluate((button) => /** @type {HTMLButtonElement} */ (button).click());
        return false;
      },
      15_000,
    );
    assert.ok(await right.isDisabled(), "right arrow is disabled at the end");
    await c.shot("overflow-end");

    // Ctrl+1 / Ctrl+9 scroll their tab into view.
    await c.page.keyboard.press("Control+1");
    await until("Ctrl+1 to bring the first tab into view", () => tabInView(c, 0));
    await c.page.keyboard.press("Control+9");
    const last = (await c.page.locator("#tabs .tab").count()) - 1;
    await until("Ctrl+9 to bring the last tab into view", () => tabInView(c, last));
    await c.shot("overflow-ctrl9");

    // Middle-click closes a tab; the close button is the same code path (tab-close.e2e.mjs).
    const count = await c.page.locator("#tabs .tab").count();
    await c.page.locator("#tabs .tab:visible").first().click({ button: "middle" });
    await until("middle-click to close a tab", async () => (await c.page.locator("#tabs .tab").count()) === count - 1);
  } finally {
    await c.close();
  }
});

test("groups fold only by hand: no tab switch folds a group, a switch into a folded group unfolds it", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a", "ws-b", "ws-c"] });
  try {
    for (const dir of ["ws-a", "ws-b", "ws-c"]) await openShell(c, dir);
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-b", "ws-c"], "opening tabs folds nothing");

    // Ctrl+Tab cycles, held or released, fold nothing.
    await c.page.keyboard.down("Control");
    await c.page.keyboard.press("Tab");
    await c.page.keyboard.press("Tab");
    await sleep(NOTHING_FOLDS_WAIT_MS);
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-b", "ws-c"], "nothing folds while Ctrl is held");
    await c.page.keyboard.up("Control");
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-b", "ws-c"], "releasing Ctrl folds nothing");

    // Neither do Ctrl+1 and a click on a tab.
    await c.page.keyboard.press("Control+1");
    await c.page.locator("#tabs .tab:visible .tabmain").last().click();
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-b", "ws-c"], "Ctrl+1 and a click fold nothing");

    // A manual fold stays folded while you switch between the other groups.
    await c.page.locator('.tabgroup-toggle[title$="/ws-b"]').click();
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-c"]);
    await c.page.keyboard.press("Control+1");
    await c.page.keyboard.press("Control+9");
    await openShell(c, "ws-a");
    await c.page.locator('.tabgroup-toggle[title$="/ws-c"]').locator("xpath=..").locator(".tabmain").first().click();
    await sleep(NOTHING_FOLDS_WAIT_MS);
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-c"], "a hand-folded group stays folded");
    await c.shot("manual-fold");

    // Fold the active tab's own group too: the restore must not unfold it to show the active tab.
    await c.page.locator('.tabgroup-toggle[title$="/ws-c"]').click();
    assert.deepEqual(await openGroups(c), ["ws-a"]);
    const activeGroup = () =>
      c.page.evaluate(
        () =>
          document
            .querySelector("#tabs .tab.active")
            ?.closest(".tabgroup")
            ?.querySelector(".tabgroup-toggle")
            ?.getAttribute("title")
            ?.split("/")
            .pop() ?? "",
      );
    assert.equal(await activeGroup(), "ws-c", "precondition: the active tab is in ws-c");

    // Both hand folds survive a reload, and restoring the active tab (in folded ws-c) unfolds nothing.
    await callApp(c, "features/persistence.js", "saveLayout");
    await c.page.reload();
    await until("the tabs to be restored", async () => (await c.page.locator("#tabs .tab").count()) === 4);
    assert.equal(await activeGroup(), "ws-c", "the active tab is restored");
    await sleep(NOTHING_FOLDS_WAIT_MS);
    assert.deepEqual(await openGroups(c), ["ws-a"], "the fold state is restored as it was");

    // Switching to a tab inside a folded group unfolds it so the selection is visible.
    await c.page.keyboard.press("Control+Shift+Tab");
    await until("Ctrl+Shift+Tab into ws-b to unfold it", async () => (await openGroups(c)).join() === "ws-a,ws-b");
  } finally {
    await c.close();
  }
});

/** Index (in strip order) of the active tab. */
const activeTabIndex = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() => [...document.querySelectorAll("#tabs .tab")].findIndex((t) => t.classList.contains("active")));

test("Ctrl+Tab keeps the target tab in view and folds nothing", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a", "ws-b", "ws-c"] });
  try {
    for (let i = 0; i < 12; i++) await openShell(c, ["ws-a", "ws-b", "ws-c"][i % 3] ?? "ws-a");
    await c.page.evaluate(() => {
      /** @type {HTMLElement} */ (document.getElementById("tabs")).scrollLeft = 0;
    });
    const before = await activeTabIndex(c);
    assert.equal(before, 11, "the last tab is active");

    // Ctrl+Shift+Tab to the tab before it: off-screen at scrollLeft 0, and nothing folds, so only
    // scrolling can bring it into view.
    assert.equal(await tabInView(c, before - 1), false, "precondition: the target starts off-screen");
    await c.page.keyboard.down("Control");
    await c.page.keyboard.press("Shift+Tab");
    await until("the cycle to select the previous tab", async () => (await activeTabIndex(c)) === before - 1);
    await until("Ctrl+Shift+Tab to scroll its target into view", () => tabInView(c, before - 1));
    await sleep(NOTHING_FOLDS_WAIT_MS);
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-b", "ws-c"], "nothing folded while Ctrl is held");
    assert.ok(await tabInView(c, before - 1), "the target is still in view");
    await c.shot("overflow-ctrl-held");
    await c.page.keyboard.up("Control");
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-b", "ws-c"], "releasing Ctrl folds nothing");
  } finally {
    await c.close();
  }
});
