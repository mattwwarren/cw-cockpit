// The pane "⋯" menu and the tab context menu: the keyboard-reachable route to every move (drag is
// never the only way, see pane-drag.e2e.mjs for the pointer route).
//
// Acceptance criteria:
//  - Every pane header has a "pane actions" button; Enter opens the menu, arrows move through it, Enter
//    picks, Esc closes it and focus returns to that button. A server pane has no such button.
//  - The pane menu offers Move to new tab (disabled for a lone pane), one Move to tab entry per other tab
//    and one Swap with entry per neighbour; picking one does it and the moved pane has focus.
//  - A tab's context menu (right-click, Menu key or Shift+F10 on the focused tab) offers Move left and
//    Move right inside the tab's group; the end positions are disabled; focus returns to the tab.
//  - Esc on the launcher menus (the + button) returns focus to the control that opened them.
//  - Both menus pass the axe scan.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit, pressNativeKey } from "./harness.mjs";
import {
  activeTabIndex,
  callApp,
  markPanes,
  paneInfo,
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

const menuItems = () => c.page.locator("#menu [role='menuitem']");
const focusedPaneButton = () => c.page.locator(".tabview.active .pane.focused .movebtn");
const menuOpen = () => c.page.locator("#menu:not([hidden])");

/** Opens a tab of two panes: returns their keys. */
async function splitTab() {
  await openShell(c, "alpha");
  await splitRight(c);
  const keys = await markPanes(c);
  return /** @type {[string, string]} */ (keys);
}

/** Opens `n` shells in one workspace: they share one group and the last is active. */
async function groupOfTabs(n) {
  for (let i = 0; i < n; i++) await openShell(c, "alpha");
  return tabKeys(c);
}

/** Whether the element with keyboard focus is `selector`'s first match. */
const isFocused = (/** @type {string} */ selector) =>
  c.page.evaluate((sel) => document.activeElement === document.querySelector(sel), selector);

test("the pane actions button opens the menu by keyboard, arrows move, Esc closes and returns focus", async () => {
  await splitTab();
  const button = focusedPaneButton();
  assert.equal(await button.getAttribute("aria-label"), "pane actions");
  assert.match((await button.getAttribute("title")) ?? "", /^Pane actions:/);
  assert.equal(await button.getAttribute("aria-haspopup"), "menu");
  await button.focus();
  await button.press("Enter");
  await menuOpen().waitFor();
  const head = (await c.page.locator("#menu .menuhead").textContent()) ?? "";
  assert.match(head, /^Pane actions · .+/);
  assert.equal(await menuItems().first().getAttribute("role"), "menuitem");
  assert.equal(await isFocused("#menu [role='menuitem']"), true, "the first entry has focus");
  await assertAccessible(c.page, "pane-menu", { within: "#menu" });
  await c.shot("pane-menu");
  await c.page.keyboard.press("ArrowDown");
  assert.equal(await isFocused("#menu [role='menuitem']:nth-of-type(1)"), false, "arrows move through the entries");
  await c.page.keyboard.press("Escape");
  await c.page.locator("#menu").waitFor({ state: "hidden" });
  assert.equal(await isFocused(".tabview.active .pane.focused .movebtn"), true, "focus is back on the button");
});

test("Move to new tab by arrow keys and Enter puts the pane in its own tab, focused", async () => {
  const [a, b] = await splitTab();
  const button = focusedPaneButton();
  await button.focus();
  await button.press("Enter");
  await menuOpen().waitFor();
  await c.page.keyboard.press("ArrowDown");
  await c.page.keyboard.press("ArrowUp");
  await c.page.keyboard.press("Enter");
  await until("the new tab", async () => (await tabCount(c)) === 2);
  assert.deepEqual((await tabInfo(c, 0)).keys, [a]);
  assert.deepEqual((await tabInfo(c, 1)).keys, [b]);
  assert.equal(await activeTabIndex(c), 1);
  const moved = await paneInfo(c, b);
  assert.equal(moved.focused, true);
  assert.equal(moved.termFocused, true);
  assert.equal(moved.keep, b, "the same terminal");
});

test("a lone pane's menu disables Move to new tab but still offers Move to tab", async () => {
  await openShell(c, "alpha");
  await openShell(c, "beta");
  await focusedPaneButton().click();
  await menuOpen().waitFor();
  const first = menuItems().first();
  assert.match((await first.textContent()) ?? "", /Move to new tab/);
  assert.match((await first.textContent()) ?? "", /already alone in its tab/);
  assert.equal(await first.isDisabled(), true);
  assert.deepEqual(await c.page.locator("#menu .section").allTextContents(), ["Move to tab"]);
  assert.equal(await menuItems().count(), 2, "Move to new tab and one tab");
  assert.equal(
    await isFocused("#menu [role='menuitem']:not(:disabled)"),
    true,
    "focus starts on the first enabled entry",
  );
});

test("Swap with and Move to tab work by mouse and list every destination", async () => {
  const [a, b] = await splitTab();
  await openShell(c, "beta"); // tab 1, active
  const [lone] = await markPanes(c);
  assert.ok(lone);
  await callApp(c, "features/tabs.js", "activateTab", { tab: 0 });
  // Swap with: items are [Move to new tab, Move to tab x1, Swap with x1].
  await c.page.locator(".tabview.active .pane.focused .movebtn").click();
  await menuOpen().waitFor();
  assert.deepEqual(await c.page.locator("#menu .section").allTextContents(), ["Move to tab", "Swap with"]);
  assert.equal(await menuItems().count(), 3);
  await menuItems().nth(2).click();
  assert.deepEqual((await tabInfo(c, 0)).keys, [b, a], "swapped");
  assert.equal((await tabInfo(c, 0)).focus, b, "the pane that was acted on keeps focus");
  // Move to tab.
  await c.page.locator(".tabview.active .pane.focused .movebtn").click();
  await menuOpen().waitFor();
  await menuItems().nth(1).click();
  await until("the move", async () => (await activeTabIndex(c)) === 1);
  assert.deepEqual((await tabInfo(c, 1)).keys, [lone, b]);
  assert.equal((await tabInfo(c, 1)).focus, b);
  assert.deepEqual((await tabInfo(c, 0)).keys, [a]);
});

test("the tab menu reorders a tab inside its group by right-click and returns focus to the tab", async () => {
  const [k0, k1, k2] = await groupOfTabs(3);
  const first = c.page.locator("#tabs .tab .tabmain").nth(0);
  const id = await first.getAttribute("id");
  assert.ok(id);
  await first.click({ button: "right" });
  await menuOpen().waitFor();
  assert.match((await c.page.locator("#menu .menuhead").textContent()) ?? "", /^Tab actions · .+/);
  assert.deepEqual(await menuItems().allTextContents(), ["Move left", "Move right", "Rename…"]);
  assert.equal(await menuItems().nth(0).isDisabled(), true, "the first tab cannot move left");
  assert.equal(await menuItems().nth(1).isDisabled(), false);
  await assertAccessible(c.page, "tab-menu", { within: "#menu" });
  await c.shot("tab-menu");
  await menuItems().nth(1).click();
  assert.deepEqual((await stripOrder(c))[0], [k1, k0, k2], "the first tab moved right");
  assert.equal(await isFocused(`#${id}`), true, "focus is back on the tab that moved");
  // The layout was saved: the order survives in state.tabList too.
  assert.deepEqual(await tabKeys(c), [k1, k0, k2]);
});

test("the tab menu's last position disables Move right", async () => {
  await groupOfTabs(2);
  await c.page.locator("#tabs .tab .tabmain").nth(1).click({ button: "right" });
  await menuOpen().waitFor();
  assert.equal(await menuItems().nth(0).isDisabled(), false);
  assert.equal(await menuItems().nth(1).isDisabled(), true);
});

/** Presses a context-menu key on the focused tab button: through the page first, as native input if that does nothing. */
async function pressContextKey(/** @type {string} */ viaPage, /** @type {string} */ viaNative) {
  await c.page.keyboard.press(viaPage);
  const opened = await menuOpen()
    .waitFor({ timeout: 1500 })
    .then(
      () => true,
      () => false,
    );
  if (opened) return "page";
  await pressNativeKey(c.app, viaNative);
  await menuOpen().waitFor({ timeout: 3000 });
  return "native";
}

for (const [name, viaPage, viaNative] of [
  ["the Menu key", "ContextMenu", "Menu"],
  ["Shift+F10", "Shift+F10", "Shift+F10"],
]) {
  test(`${name} on a focused tab opens its menu next to the tab, and Esc returns focus`, async () => {
    await groupOfTabs(2);
    const tab = c.page.locator("#tabs .tab .tabmain").nth(1);
    const id = await tab.getAttribute("id");
    await tab.focus();
    const route = await pressContextKey(viaPage, viaNative);
    process.stderr.write(`context key ${name} reached contextmenu through ${route} input\n`);
    assert.match((await c.page.locator("#menu .menuhead").textContent()) ?? "", /^Tab actions · /);
    const box = await tab.boundingBox();
    const menu = await c.page.locator("#menu").boundingBox();
    assert.ok(box && menu);
    assert.ok(Math.abs(menu.x - box.x) <= box.width + 40, "the menu opens beside the tab, not at the window corner");
    assert.ok(menu.y >= box.y, "and not above it");
    await c.page.keyboard.press("Escape");
    await c.page.locator("#menu").waitFor({ state: "hidden" });
    assert.equal(await isFocused(`#${id}`), true, "focus returns to the tab");
  });
}

test("a server pane has no pane actions button", async () => {
  await c.close();
  c = await launchCockpit({
    workspaceDirs: ["project"],
    workspaceFiles: [{ path: "project/scripts/serve.sh", content: "#!/bin/sh\nexec sleep 30\n", mode: 0o755 }],
    servers: [{ id: "srv", label: "Demo server", path: "project", command: ["scripts/serve.sh"] }],
  });
  await c.page.locator("#servers summary").click();
  const start = c.page.locator("#servernew");
  await start.locator('option[value="srv"]').waitFor({ state: "attached" });
  await start.focus();
  await start.press("ArrowDown");
  await start.press("Enter");
  await c.page.getByRole("tab", { name: /Demo server/ }).waitFor();
  await c.page.locator("#servers .pane .phead").waitFor({ state: "attached" });
  assert.equal(await c.page.locator("#servers .pane .movebtn").count(), 0, "no dead control on a server pane");
  assert.ok((await c.page.locator("#servers .pane .pbtn").count()) > 0, "the other header buttons are there");
});

test("Esc on the + launcher menu returns focus to the + button", async () => {
  await c.page.locator("#addtab").click();
  await menuOpen().waitFor();
  await c.page.keyboard.press("Escape");
  await c.page.locator("#menu").waitFor({ state: "hidden" });
  assert.equal(await isFocused("#addtab"), true);
});
