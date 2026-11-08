// Tab strip arrows and keyboard focus (UX-CONVENTIONS.md "Tabs" overflow).
//
// Acceptance criteria:
//  - When the strip stops overflowing (groups collapse) while a scroll arrow has keyboard focus,
//    the arrows disappear and focus moves to the "+" button instead of falling to the page.

import assert from "node:assert/strict";
import { test } from "node:test";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("a focused scroll arrow that disappears hands focus to the + button", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a", "ws-b", "ws-c"] });
  try {
    for (let i = 0; i < 12; i++) await openShell(c, ["ws-a", "ws-b", "ws-c"][i % 3] ?? "ws-a");
    // Focus mode folds every group but the one you settled in; wait for that before unfolding.
    await until("focus mode to fold", async () => (await c.page.locator("#tabs .tabgroup.collapsed").count()) >= 2);
    // Open every group (in the page, so focus stays where it is) until the strip overflows.
    await c.page.evaluate(() => {
      for (const toggle of document.querySelectorAll("#tabs .tabgroup.collapsed .tabgroup-toggle"))
        if (toggle instanceof HTMLElement) toggle.click();
    });
    const right = c.page.getByRole("button", { name: "Scroll tabs right" });
    await right.waitFor({ state: "visible" });
    await right.focus();
    assert.equal(await c.page.evaluate(() => document.activeElement?.id), "tabs-right");
    await c.shot("arrow-focused");
    // Collapse every group: the strip no longer overflows and the arrows hide.
    await c.page.evaluate(() => {
      const open = [...document.querySelectorAll("#tabs .tabgroup:not(.collapsed) .tabgroup-toggle")];
      for (const toggle of open) if (toggle instanceof HTMLElement) toggle.click();
    });
    await right.waitFor({ state: "hidden" });
    await until(
      "focus to move to +",
      async () => (await c.page.evaluate(() => document.activeElement?.id)) === "addtab",
    );
    await c.shot("arrow-gone-focus-on-plus");
  } finally {
    await c.close();
  }
});
