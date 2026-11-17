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
    // Every group stays open (nothing folds on its own), so twelve tabs overflow the strip.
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
