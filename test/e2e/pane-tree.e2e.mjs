// DOM tree operations under pane mobility: detaching a pane from its split without killing its
// session, swapping two panes, inserting a pane before a target, and closing a tab while keeping one
// pane alive. These are the building blocks of every move; the user-facing flows are pane-move,
// pane-menu and pane-drag. They are driven through the app's own modules (callApp), because no UI
// calls them directly yet.
//
// Acceptance criteria:
//  - detachLeaf takes one pane out of a split and the sibling fills the tab; the pane's terminal
//    element and socket stay alive. A lone pane cannot be detached.
//  - swapPanes reverses two panes of one tab in the tree and the DOM and keeps each slot's ratio.
//  - insertSplit(..., before) puts the new pane first with a 50/50 split.
//  - closeTab(tab, keep) disposes every pane of the tab except `keep`, and makes keep's tab active.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { openShell } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import {
  activeTabIndex,
  callApp,
  layoutWrites,
  markPanes,
  paneInfo,
  recordLayoutWrites,
  setRootRatio,
  splitRight,
  tabCount,
  tabInfo,
} from "./pane-kit.mjs";

/** @type {import("./flows.mjs").Cockpit} */
let c;
beforeEach(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"], launchers: [{ id: "sh", label: "Shell", command: null }] });
});
afterEach(async () => {
  await c?.close();
});

/** A tab with two panes: returns their keys, first pane first. */
async function twoPanes() {
  await openShell(c, "alpha");
  await splitRight(c);
  const keys = await markPanes(c);
  assert.equal(keys.length, 2);
  return /** @type {[string, string]} */ (keys);
}

test("detachLeaf takes a pane out of its split and leaves its terminal and socket alive", async () => {
  const [a, b] = await twoPanes();
  const focusedBefore = (await tabInfo(c, 0)).focus;
  assert.equal(focusedBefore, b, "the new pane is focused");
  assert.equal(await callApp(c, "features/splits.js", "detachLeaf", { pane: b }), true);
  const info = await paneInfo(c, b);
  assert.equal(info.exists, true);
  assert.equal(info.closed, false, "a detached pane is not disposed");
  assert.equal(info.wsOpen, true, "its socket is still open");
  assert.equal(info.keep, b, "the same .xterm element, not a rebuilt one");
  assert.equal(info.inDocument, false, "it is out of the tab until something re-attaches it");
  const tab = await tabInfo(c, 0);
  assert.deepEqual(tab.keys, [a]);
  assert.deepEqual(tab.domKeys, [a]);
  assert.equal(tab.focus, a, "focus is repaired onto the sibling");
  assert.equal(tab.rootRatio, null, "the sibling is the tab's root");
  assert.deepEqual(tab.flexes, ["1 1 0px"], "the sibling fills the tab");
});

test("detachLeaf on a lone pane returns false and changes nothing", async () => {
  await openShell(c, "alpha");
  const [a] = await markPanes(c);
  assert.ok(a);
  assert.equal(await callApp(c, "features/splits.js", "detachLeaf", { pane: a }), false);
  const tab = await tabInfo(c, 0);
  assert.deepEqual(tab.keys, [a]);
  const info = await paneInfo(c, a);
  assert.equal(info.inDocument, true);
  assert.equal(info.closed, false);
});

test("swapPanes reverses the panes in the tree and the DOM and each slot keeps its ratio", async () => {
  const [a, b] = await twoPanes();
  await setRootRatio(c, 0, 0.3);
  const before = await tabInfo(c, 0);
  assert.equal(before.flexes[0], "300 1 0px");
  assert.equal(before.flexes[1], "700 1 0px");
  assert.equal(await callApp(c, "features/splits.js", "swapPanes", { pane: a }, { pane: b }), true);
  const after = await tabInfo(c, 0);
  assert.deepEqual(after.keys, [b, a]);
  assert.deepEqual(after.domKeys, [b, a]);
  assert.deepEqual(after.flexes, ["300 1 0px", "700 1 0px"], "the first slot is still 30%");
  assert.equal(after.rootRatio, 0.3);
  for (const key of [a, b]) {
    const info = await paneInfo(c, key);
    assert.equal(info.closed, false);
    assert.equal(info.keep, key);
  }
});

test("swapPanes refuses panes of different tabs and a pane with itself", async () => {
  const [a] = await twoPanes();
  await openShell(c, "alpha");
  const [lone] = await markPanes(c);
  assert.ok(lone);
  const arrangement = await tabInfo(c, 0);
  assert.equal(
    await callApp(c, "features/splits.js", "swapPanes", { pane: a }, { pane: lone }),
    false,
    "different tabs",
  );
  assert.equal(
    await callApp(c, "features/splits.js", "swapPanes", { pane: lone }, { pane: lone }),
    false,
    "a lone pane",
  );
  assert.deepEqual(await tabInfo(c, 0), arrangement);
});

test("insertSplit with before puts the inserted pane first at a 50/50 ratio", async () => {
  const [a, b] = await twoPanes();
  await setRootRatio(c, 0, 0.3);
  assert.equal(await callApp(c, "features/splits.js", "detachLeaf", { pane: b }), true);
  await callApp(c, "features/splits.js", "insertSplit", { pane: a }, { pane: b }, "row", true);
  const tab = await tabInfo(c, 0);
  assert.deepEqual(tab.keys, [b, a]);
  assert.deepEqual(tab.domKeys, [b, a]);
  assert.equal(tab.rootRatio, 0.5);
  assert.deepEqual(tab.flexes, ["500 1 0px", "500 1 0px"]);
  assert.equal((await paneInfo(c, b)).inDocument, true);
});

/**
 * Four tabs [X, Y, Z, W]: Y held two panes and its second pane `moved` now stands alone in W (it was
 * detached and given its own tab, which does not activate it). Z is the neighbour of Y. Returns the
 * keys of Y's remaining pane and of the moved pane.
 */
async function fourTabsWithMovedPane() {
  await openShell(c, "alpha"); // X
  await openShell(c, "alpha"); // Y
  await splitRight(c);
  const [y, moved] = await markPanes(c);
  assert.ok(y && moved);
  await openShell(c, "alpha"); // Z
  assert.equal(await callApp(c, "features/splits.js", "detachLeaf", { pane: moved }), true);
  await callApp(c, "features/tabs.js", "createTab", { node: moved }, { pane: moved });
  assert.equal(await tabCount(c), 4);
  return { y, moved };
}

test("closeTab with keep disposes the other panes only and activates keep's tab, not the neighbour", async () => {
  const { y, moved } = await fourTabsWithMovedPane();
  await callApp(c, "features/tabs.js", "activateTab", { tab: 1 });
  await callApp(c, "features/tabs.js", "closeTab", { tab: 1 }, { pane: moved });
  assert.equal((await paneInfo(c, y)).closed, true, "the tab's other pane is disposed");
  const kept = await paneInfo(c, moved);
  assert.equal(kept.closed, false, "keep is not disposed");
  assert.equal(kept.wsOpen, true);
  assert.equal(kept.keep, moved);
  // tabList is now [X, Z, W]: the neighbour Z is slot 1, keep's tab W is slot 2 and is the active one.
  assert.equal((await tabInfo(c, 2)).keys[0], moved);
  assert.equal(await activeTabIndex(c), 2);
});

test("closeTab with one argument still activates the neighbour", async () => {
  await openShell(c, "alpha");
  await openShell(c, "alpha");
  await openShell(c, "alpha");
  await callApp(c, "features/tabs.js", "activateTab", { tab: 1 });
  await callApp(c, "features/tabs.js", "closeTab", { tab: 1 });
  assert.equal(await activeTabIndex(c), 1, "the tab that took the closed tab's slot is active");
});

test("closeTab with keep, when neither tab is active, activates keep's tab and writes the layout once", async () => {
  const { moved } = await fourTabsWithMovedPane();
  await callApp(c, "features/tabs.js", "activateTab", { tab: 0 });
  await recordLayoutWrites(c);
  await callApp(c, "features/tabs.js", "closeTab", { tab: 1 }, { pane: moved });
  assert.equal(await activeTabIndex(c), 2, "W (now slot 2) is active");
  assert.equal((await tabInfo(c, 2)).keys[0], moved);
  assert.equal((await layoutWrites(c)).length, 1, "one layout write");
});

test("closeTab with keep writes the layout once and activates nothing when keep's tab is already active", async () => {
  const { moved } = await fourTabsWithMovedPane();
  await callApp(c, "features/tabs.js", "activateTab", { tab: 3 }); // W, keep's tab
  await recordLayoutWrites(c);
  await callApp(c, "features/tabs.js", "closeTab", { tab: 1 }, { pane: moved });
  assert.equal(await activeTabIndex(c), 2, "W is still the active tab (it slid to slot 2)");
  assert.equal((await tabInfo(c, 2)).keys[0], moved);
  assert.equal((await layoutWrites(c)).length, 1, "one layout write");
});
