// Tab strip: each tab belongs to exactly one tablist, also while tabs change workspace group.
//
// Acceptance criteria:
//  - A tab whose workspace changes (a split's first pane closes, and the remaining pane is in
//    another directory) moves to the other group's tablist; afterwards no tab id is owned by two
//    tablists and every tablist owns exactly the tabs its group holds, in strip order.

import assert from "node:assert/strict";
import { test } from "node:test";
import { axNodesWithRole } from "./ax-tree.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** For each group: the ids its tablist owns and the ids of the tab buttons it holds. */
const ownership = (/** @type {import("./flows.mjs").Cockpit} */ c) =>
  c.page.evaluate(() =>
    [...document.querySelectorAll("#tabs .tabgroup")].map((group) => ({
      path: group.querySelector(".tabgroup-toggle")?.getAttribute("title") ?? "",
      owns: (group.querySelector('[role="tablist"]')?.getAttribute("aria-owns") ?? "").split(" ").filter(Boolean),
      holds: [...group.querySelectorAll(".tabmain")].map((button) => button.id),
    })),
  );

test("a tab that moves to another group is owned by that group's tablist only", async () => {
  const c = await launchCockpit({
    workspaceDirs: ["ws-a", "ws-b"],
    launchers: [{ id: "sh", label: "Shell", command: null }],
  });
  try {
    await openShell(c, "ws-a"); // U: first in the list, keeps ws-a's group alive
    await openShell(c, "ws-a"); // T: will move (second in the list, so its new group is reached after its old one)
    await openShell(c, "ws-b"); // V
    // Focus mode folds ws-a 400 ms after the last open; wait for that, or the settle could fold it again
    // right after the unfolding below.
    await until(
      "focus mode to fold ws-a",
      async () => (await c.page.locator("#tabs .tabgroup.collapsed").count()) >= 1,
    );
    // Unfold everything so every tablist is visible and owns its tabs.
    await c.page.evaluate(() => {
      for (const toggle of document.querySelectorAll("#tabs .tabgroup.collapsed .tabgroup-toggle"))
        if (toggle instanceof HTMLElement) toggle.click();
    });
    // Tab T: split it, so it holds two panes.
    await c.page.locator("#tabs .tabgroup:first-child .tab .tabmain").nth(1).click();
    await c.page.locator(".tabview.active .pane .splitbtn").first().click();
    await until("the split", async () => (await c.page.locator(".tabview.active .pane").count()) === 2);
    // A split pane in another workspace happens only through a restored layout, so set it up directly:
    // the second pane is in ws-b's directory, then the first pane closes and T's workspace changes.
    await c.page.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { state } = await import(new URL("core/state.js", base).href);
      const ws = state.tabList.at(-1)?.root.pane?.dir;
      const second = state.tabList[1].root.b?.pane;
      if (!ws || !second) throw new Error("test setup: no split or no ws-b directory");
      second.dir = ws;
    });
    await c.page.locator(".tabview.active .pane").first().locator(".pclose").click(); // close the first pane
    await until("one pane left", async () => (await c.page.locator(".tabview.active .pane").count()) === 1);
    await c.page.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { refreshTabGroups } = await import(new URL("features/tab-groups.js", base).href);
      refreshTabGroups(); // what the next poll does
    });

    const groups = await ownership(c);
    assert.equal(groups.length, 2, "ws-a and ws-b groups");
    const allOwned = groups.flatMap((g) => g.owns);
    assert.equal(new Set(allOwned).size, allOwned.length, `a tab is owned twice: ${JSON.stringify(groups)}`);
    for (const group of groups) assert.deepEqual(group.owns, group.holds, `${group.path} owns what it holds`);
    assert.equal(
      groups.reduce((n, g) => n + g.holds.length, 0),
      3,
      "all three tabs are somewhere",
    );
    assert.ok(
      groups.some((g) => g.path.endsWith("/ws-b") && g.holds.length === 2),
      `T moved into ws-b: ${JSON.stringify(groups)}`,
    );
    // And the browser agrees: every visible tab appears once across the tablists.
    const lists = await axNodesWithRole(c.page, "tablist");
    assert.equal(
      lists.reduce((n, list) => n + list.children.length, 0),
      3,
    );
  } finally {
    await c.close();
  }
});
