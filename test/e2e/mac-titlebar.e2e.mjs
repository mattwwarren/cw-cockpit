// The macOS title row (UX-CONVENTIONS.md "Window chrome").
//
// Acceptance criteria:
//  - On macOS the window starts with an empty drag row that holds only the native traffic lights:
//    no app-drawn menu or window buttons (macOS has its own).
//  - The tab bar and the sidebar header sit wholly below that row, so a double-click on the row
//    always has somewhere to land, however many tabs are open.
//
// There is no Mac in the loop: the page is told it runs on one (navigator.platform) and loaded
// without desktopMenus=1, as main.mjs does on darwin. The native double-click and the traffic
// light position are not verifiable here.

import assert from "node:assert/strict";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("macOS: tabs and sidebar sit below an empty drag row", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await c.page.addInitScript(() => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }));
    const url = new URL(c.page.url());
    url.searchParams.delete("desktopMenus");
    await c.page.goto(url.href);
    await openShell(c, "alpha");

    const facts = await c.page.evaluate(() => {
      const row = /** @type {HTMLElement} */ (document.getElementById("desktopmenubar"));
      const box = row.getBoundingClientRect();
      const top = (/** @type {string} */ selector) => document.querySelector(selector)?.getBoundingClientRect().top;
      return {
        height: box.height,
        bottom: box.bottom,
        region: getComputedStyle(row).getPropertyValue("-webkit-app-region"),
        drawnButtons: [...row.querySelectorAll("button")].filter((b) => b.getClientRects().length > 0).length,
        tabbarTop: top("#tabbar"),
        sidebarTop: top("#tree h1"),
      };
    });
    assert.ok(facts.height >= 28, `the drag row is ${facts.height}px high`);
    assert.equal(facts.region, "drag");
    assert.equal(facts.drawnButtons, 0, "macOS draws its own buttons and menu");
    assert.ok((facts.tabbarTop ?? 0) >= facts.bottom, "the tab bar is below the drag row");
    assert.ok((facts.sidebarTop ?? 0) >= facts.bottom, "the sidebar header is below the drag row");
    await c.shot("mac-title-row");
    await assertAccessible(c.page, "mac-title-row");
  } finally {
    await c.close();
  }
});
