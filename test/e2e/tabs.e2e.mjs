// Tab strip: overflow, middle-click close and focus mode (UX-CONVENTIONS.md "Tabs").
//
// Acceptance criteria:
//  - With more tabs than fit, no scrollbar is drawn; "Scroll tabs left/right" buttons appear,
//    the left one is disabled at the start and the right one at the end.
//  - Clicking an arrow and turning the mouse wheel over the strip scroll it sideways.
//  - Ctrl+1 and Ctrl+9 bring the first / last tab into the strip's visible area.
//  - Middle-clicking a tab closes (detaches) it.
//  - Focus mode: the group of the workspace you settle in is unfolded and the others fold, but
//    never while Ctrl is held for Ctrl+Tab: nothing folds (not even after 400 ms) until Ctrl is
//    released, or the window loses focus. Any other switch settles after 400 ms idle.
//  - A manual fold or unfold with a group's button still works.
//  - An overflowing strip, arrows included (one disabled, one enabled), passes the axe scan.

import assert from "node:assert/strict";
import { test } from "node:test";
import { FOCUS_SETTLE_MS } from "../../public/lib/tab-order.js";
import { assertAccessible } from "./axe.mjs";
import { openShell, sleep, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

// How long to watch for something that must NOT happen (a group folding): the idle settle plus a margin.
// A fixed wait is only ever used for such negative assertions; everything that should happen is awaited.
const NO_FOLD_WAIT_MS = FOCUS_SETTLE_MS + 250;

/** Workspace directories (last path segment) whose group is currently unfolded. */
const openGroups = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() =>
    [...document.querySelectorAll("#tabs .tabgroup:not(.collapsed) .tabgroup-toggle")]
      .map((b) => b.getAttribute("title")?.split("/").pop() ?? "")
      .sort(),
  );

/** Unfolds every folded group by clicking its button, as an operator would. */
async function unfoldAll(/** @type {Cockpit} */ c) {
  const folded = c.page.locator("#tabs .tabgroup.collapsed .tabgroup-toggle");
  while ((await folded.count()) > 0) await folded.first().click();
}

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

test("overflowing tabs: arrows, wheel, Ctrl+1 / Ctrl+9 and middle-click", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a", "ws-b", "ws-c"] });
  try {
    for (let i = 0; i < 12; i++) await openShell(c, ["ws-a", "ws-b", "ws-c"][i % 3] ?? "ws-a");
    await until("focus mode to fold all but the last workspace", async () => (await openGroups(c)).join() === "ws-c");
    await unfoldAll(c);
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
    await c.page.evaluate(() => {
      /** @type {HTMLElement} */ (document.getElementById("tabs")).scrollLeft = 0;
    });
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
    assert.ok(await left.isEnabled(), "left arrow enables once scrolled");
    await left.click();
    await until("the left arrow to scroll back to the start", async () => (await strip(c)).left === 0);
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

    // Ctrl+1 / Ctrl+9 land on their tab. (This checks the end state only: focus mode refolds the other
    // groups 400 ms later, which can leave no overflow at all; the scroll-into-view itself is proved
    // in the Ctrl-held test below, where nothing folds.)
    await c.page.keyboard.press("Control+1");
    await until("Ctrl+1 to bring the first tab into view", () => tabInView(c, 0));
    await c.page.keyboard.press("Control+9");
    const last = (await c.page.locator("#tabs .tab").count()) - 1;
    await until("Ctrl+9 to bring the last tab into view", () => tabInView(c, last));
    await c.shot("overflow-ctrl9");

    // Middle-click closes a tab; the close button's behaviour (detach) is the same code path.
    const count = await c.page.locator("#tabs .tab").count();
    await c.page.locator("#tabs .tab:visible").first().click({ button: "middle" });
    await until("middle-click to close a tab", async () => (await c.page.locator("#tabs .tab").count()) === count - 1);
  } finally {
    await c.close();
  }
});

test("focus mode: nothing folds while Ctrl+Tab cycles, the workspace you stop on unfolds the rest fold", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a", "ws-b", "ws-c"] });
  try {
    for (const dir of ["ws-a", "ws-b", "ws-c"]) await openShell(c, dir);
    await until("settling in ws-c to fold ws-a and ws-b", async () => (await openGroups(c)).join() === "ws-c");
    await c.shot("focus-settled");

    // Cycling c -> a -> c opens ws-a on the way (so its selection is visible) and folds it back on
    // release, because you ended where you started: no debris.
    await c.page.keyboard.down("Control");
    await c.page.keyboard.press("Tab");
    await until("Ctrl+Tab to unfold ws-a on the way", async () => (await openGroups(c)).join() === "ws-a,ws-c");
    await c.page.keyboard.press("Shift+Tab");
    await sleep(NO_FOLD_WAIT_MS);
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-c"], "ws-a stays open for the whole cycle");
    await c.page.keyboard.up("Control");
    await until("releasing Ctrl to fold ws-a back", async () => (await openGroups(c)).join() === "ws-c");

    // A manual unfold is respected: nothing folds it until the next settle elsewhere.
    await unfoldAll(c);
    await sleep(NO_FOLD_WAIT_MS);
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-b", "ws-c"], "manual unfold stays open");

    // Hold Ctrl and tab c -> a -> b: no group folds, even well past the 400 ms idle time.
    await c.page.keyboard.down("Control");
    await c.page.keyboard.press("Tab");
    await c.page.keyboard.press("Tab");
    await until("Ctrl+Tab x2 to land in ws-b", () =>
      c.page.evaluate(
        () =>
          document
            .querySelector("#tabs .tab.active")
            ?.closest(".tabgroup")
            ?.querySelector(".tabgroup-toggle")
            ?.getAttribute("title")
            ?.endsWith("/ws-b") ?? false,
      ),
    );
    await sleep(NO_FOLD_WAIT_MS);
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-b", "ws-c"], "no group folded while Ctrl is held");
    await c.shot("focus-cycling");
    await c.page.keyboard.up("Control");
    await until("releasing Ctrl to settle in ws-b", async () => (await openGroups(c)).join() === "ws-b");
    await c.shot("focus-after-cycle");

    // A cycle into a folded group shows its selection, still without folding the old one...
    await c.page.keyboard.down("Control");
    await c.page.keyboard.press("Tab");
    await until("the target group to unfold", async () => (await openGroups(c)).join() === "ws-b,ws-c");
    await sleep(NO_FOLD_WAIT_MS);
    assert.deepEqual(await openGroups(c), ["ws-b", "ws-c"], "nothing folds mid-cycle");
    // ...and losing window focus while Ctrl is held ends the cycle just like releasing it. (Playwright
    // cannot take OS focus away from the window, so the blur event is dispatched.)
    await c.page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await until("window blur to settle in ws-c", async () => (await openGroups(c)).join() === "ws-c");
    await c.page.keyboard.up("Control"); // the late keyup finds no cycle in progress and changes nothing
    assert.deepEqual(await openGroups(c), ["ws-c"]);

    // A switch that is not a cycle (Ctrl+1) settles on its own after the idle time.
    await c.page.keyboard.press("Control+1");
    await until("Ctrl+1 to settle in ws-a after the idle time", async () => (await openGroups(c)).join() === "ws-a");

    // A click on a tab is not a cycle either.
    await c.page.locator('.tabgroup-toggle[title$="/ws-b"]').click(); // manual unfold
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-b"]);
    await c.page.locator("#tabs .tabgroup:not(.collapsed) .tab:visible .tabmain").last().click();
    await until("a click on ws-b's tab to settle there", async () => (await openGroups(c)).join() === "ws-b");
  } finally {
    await c.close();
  }
});

/** Index (in strip order) of the active tab. */
const activeTabIndex = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() => [...document.querySelectorAll("#tabs .tab")].findIndex((t) => t.classList.contains("active")));

test("Ctrl+Tab keeps the target tab in view while Ctrl is held, and cancels a pending click settle", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a", "ws-b", "ws-c"] });
  try {
    for (let i = 0; i < 12; i++) await openShell(c, ["ws-a", "ws-b", "ws-c"][i % 3] ?? "ws-a");
    await until("focus mode to fold all but the last workspace", async () => (await openGroups(c)).join() === "ws-c");
    await unfoldAll(c);
    await c.page.evaluate(() => {
      /** @type {HTMLElement} */ (document.getElementById("tabs")).scrollLeft = 0;
    });
    const before = await activeTabIndex(c);
    assert.equal(before, 11, "the last tab is active");

    // Ctrl+Shift+Tab to the tab before it: off-screen at scrollLeft 0, and with Ctrl held nothing
    // folds, so only scrolling can bring it into view.
    assert.equal(await tabInView(c, before - 1), false, "precondition: the target starts off-screen");
    await c.page.keyboard.down("Control");
    await c.page.keyboard.press("Shift+Tab");
    await until("the cycle to select the previous tab", async () => (await activeTabIndex(c)) === before - 1);
    await until("Ctrl+Shift+Tab to scroll its target into view", () => tabInView(c, before - 1));
    await sleep(NO_FOLD_WAIT_MS);
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-b", "ws-c"], "nothing folded while Ctrl is held");
    assert.ok(await tabInView(c, before - 1), "the target is still in view");
    await c.shot("overflow-ctrl-held");
    await c.page.keyboard.up("Control");
    await sleep(NO_FOLD_WAIT_MS);
    assert.deepEqual(await openGroups(c), ["ws-a", "ws-b", "ws-c"], "a cycle inside the settled ws-c folds nothing");

    // A click arms the 400 ms settle; Ctrl+Tab straight after takes over, so that timer must not fold
    // anything while Ctrl is held. (The click is dispatched in-page to keep the gap far below 400 ms.)
    await unfoldAll(c);
    await c.page.evaluate(() => {
      const group = document.querySelector('.tabgroup-toggle[title$="/ws-a"]')?.closest(".tabgroup");
      /** @type {HTMLElement | null | undefined} */ (group?.querySelector(".tabmain"))?.click();
    });
    await c.page.keyboard.down("Control");
    await c.page.keyboard.press("Tab");
    await sleep(NO_FOLD_WAIT_MS + 300);
    assert.deepEqual(
      await openGroups(c),
      ["ws-a", "ws-b", "ws-c"],
      "the pending click settle folded a group mid-cycle",
    );
    await c.page.keyboard.up("Control");
    await until("Ctrl release to settle in ws-a", async () => (await openGroups(c)).join() === "ws-a");
  } finally {
    await c.close();
  }
});
