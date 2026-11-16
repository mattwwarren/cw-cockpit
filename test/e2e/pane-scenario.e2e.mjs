// The operator story for pane mobility, driven only by menus and clicks (no module calls, no drag):
// a shell with a pane split off it, that pane moved to a tab of its own, a second pane beside it,
// and the two swapped. Then a reload: the arrangement must come back, not just the tab count.
//
// Acceptance criteria:
//  - Each step is reachable from the pane "⋯" menu or a header button, by mouse.
//  - The end state is two tabs in one workspace group: [S1] and [S2 | V1].
//  - After a reload the same panes are in the same tabs in the same order.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { markPanes, paneKeys, splitRight, tabCount, tabKeys } from "./pane-kit.mjs";

/** @type {import("./flows.mjs").Cockpit} */
let c;
beforeEach(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"], launchers: [{ id: "sh", label: "Shell", command: null }] });
});
afterEach(async () => {
  await c?.close();
});

/** Opens the focused pane's "⋯" menu with the mouse. */
async function openPaneMenu() {
  await c.page.locator(".tabview.active .pane.focused .movebtn").click();
  await c.page.locator("#menu:not([hidden])").waitFor();
}

test("split a pane off, move it to its own tab, add a pane beside it and swap them; it survives a reload", async () => {
  await openShell(c, "alpha");
  const [s1] = await markPanes(c);
  assert.ok(s1);
  await splitRight(c); // V1, focused
  const [, v1] = await markPanes(c);
  assert.ok(v1);

  // V1 to its own tab: the first menu entry.
  await openPaneMenu();
  await c.page.locator("#menu [role='menuitem']").first().click();
  await until("V1's tab", async () => (await tabCount(c)) === 2);

  // S2 beside V1: split V1 with a new shell.
  await splitRight(c);
  const keys = await markPanes(c);
  const s2 = keys.find((k) => k !== v1);
  assert.ok(s2);

  // Swap so the tab reads [S2 | V1]: the last menu entry is "Swap with V1".
  await openPaneMenu();
  assert.ok((await c.page.locator("#menu .section").allTextContents()).includes("Swap with"));
  await c.page.locator("#menu [role='menuitem']").last().click();
  await until("the swap", async () => (await paneKeys(c, 1))[0] === s2);

  const expectedTabs = [s1, s2];
  const expectedPanes = [[s1], [s2, v1]];
  assert.equal(await c.page.locator("#tabs .tabgroup").count(), 1, "one workspace group");
  assert.equal(await c.page.locator("#tabs .tab").count(), 2, "two tabs");
  assert.deepEqual(await tabKeys(c), expectedTabs);
  assert.deepEqual([await paneKeys(c, 0), await paneKeys(c, 1)], expectedPanes);
  await c.shot("scenario-final");

  await c.page.reload();
  await until(
    "the layout to be restored",
    async () => (await tabCount(c)) === 2 && (await paneKeys(c, 1)).length === 2,
  );
  assert.deepEqual(await tabKeys(c), expectedTabs, "the same tabs in the same order after a reload");
  assert.deepEqual([await paneKeys(c, 0), await paneKeys(c, 1)], expectedPanes, "the same panes in the same places");
});
