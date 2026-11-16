// Moving a pane between places without restarting its session (R5), and reordering tabs inside a
// workspace group. These flows are driven through the app's move functions (callApp), because the
// menu and drag routes that call them are tested in pane-menu.e2e.mjs and pane-drag.e2e.mjs.
//
// Acceptance criteria:
//  - Move to new tab: the pane's terminal element survives, it answers typed input afterwards, and a
//    lone pane cannot be moved out of its own tab.
//  - Swap with: the two panes trade places, both stay live, and the swapped pane keeps focus.
//  - Move to tab: the pane lands right of the target tab's focused pane (row, 50/50), that tab becomes
//    active with the pane focused, and a source tab left empty closes without disposing the pane.
//  - A same-tab move to an edge puts the pane first/last on that side, focuses it, refreshes the tab's
//    label and groups, and saves the layout once.
//  - A move that changes a tab's first pane regroups the tab.
//  - Every move saves exactly once and never saves a layout that lists a pane in two tabs.
//  - moveTabInGroup reorders a tab inside its group and keeps group order after a reload.
//  - A move that is not allowed returns false and changes nothing.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import {
  activeTabIndex,
  callApp,
  groupInfo,
  layoutWrites,
  markPanes,
  paneDir,
  paneInfo,
  patchPane,
  recordLayoutWrites,
  splitRight,
  stripOrder,
  tabCount,
  tabInfo,
  tabKeys,
} from "./pane-kit.mjs";

const MOVE = "features/pane-move.js";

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

/** Opens a shell in `dir` and splits it: returns the two pane keys [first, second] and leaves the tab active. */
async function splitTab(dir = "alpha") {
  await openShell(c, dir);
  await splitRight(c);
  const keys = await markPanes(c);
  assert.equal(keys.length, 2);
  return /** @type {[string, string]} */ (keys);
}

/** Opens a shell in `dir` and returns its pane key. */
async function loneTab(dir = "alpha") {
  await openShell(c, dir);
  const [key] = await markPanes(c);
  assert.ok(key);
  return key;
}

/** @param {string[][][]} writes */
function assertNoPaneInTwoTabs(writes) {
  for (const write of writes) {
    const keys = write.flat();
    assert.equal(new Set(keys).size, keys.length, `a saved layout lists a pane twice: ${JSON.stringify(write)}`);
  }
}

test("movePaneToNewTab keeps the same terminal alive in its own tab", async () => {
  const [a, b] = await splitTab();
  assert.equal(await callApp(c, MOVE, "movePaneToNewTab", { pane: b }), true);
  assert.equal(await tabCount(c), 2);
  assert.deepEqual((await tabInfo(c, 0)).keys, [a]);
  assert.deepEqual((await tabInfo(c, 1)).keys, [b]);
  assert.equal(await activeTabIndex(c), 1, "the new tab is active");
  const moved = await paneInfo(c, b);
  assert.equal(moved.closed, false);
  assert.equal(moved.wsOpen, true);
  assert.equal(moved.keep, b, "the same .xterm element, not a rebuilt one");
  assert.equal(moved.focused, true);
  assert.equal(moved.termFocused, true, "the moved pane has keyboard focus");
  // The session was not restarted: it still answers. The move re-lays the pane out and resizes its pty
  // to the new grid. Wait until the pty has the grid's size before typing: a line typed mid-resize can
  // lose its Enter to the shell's redraw.
  await until("the moved pane's pty to match its grid", async () => {
    const grid = await c.page.evaluate(async (key) => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { state } = await import(new URL("core/state.js", base).href);
      const term = state.panes.get(key)?.term;
      return term ? `${term.cols} ${term.rows}` : null;
    }, b);
    // The pane key is `tmux:<session>`: target that session (this test has two shells, so not sessionOf).
    const session = `=${b.replace(/^tmux:/, "")}:`;
    return grid !== null && grid === c.tmux(["display", "-p", "-t", session, "#{pane_width} #{pane_height}"]).trim();
  });
  await c.page.keyboard.type("echo moved-$((6 * 7))\n");
  await c.waitForTerminal(/^moved-42$/m);
  await c.shot("move-new-tab");
  assert.equal(await callApp(c, MOVE, "movePaneToNewTab", { pane: b }), false, "a lone pane cannot leave its tab");
  assert.equal(await tabCount(c), 2);
});

test("swapWith trades two panes, keeps both alive and keeps focus on the swapped pane", async () => {
  const [a, b] = await splitTab();
  assert.equal((await tabInfo(c, 0)).focus, b);
  await recordLayoutWrites(c);
  assert.equal(await callApp(c, MOVE, "swapWith", { pane: a }, { pane: b }), true);
  const tab = await tabInfo(c, 0);
  assert.deepEqual(tab.keys, [b, a]);
  assert.deepEqual(tab.domKeys, [b, a]);
  assert.equal(tab.focus, a, "the pane that was acted on has focus");
  const swapped = await paneInfo(c, a);
  assert.equal(swapped.focused, true);
  assert.equal(swapped.termFocused, true);
  for (const key of [a, b]) {
    const info = await paneInfo(c, key);
    assert.equal(info.closed, false);
    assert.equal(info.keep, key);
  }
  assert.deepEqual(await layoutWrites(c), [[[b, a]]], "one layout write with the new order");
});

test("movePaneToTab puts the pane right of the target's focused pane and activates that tab", async () => {
  const [a, b] = await splitTab();
  const target = await loneTab(); // tab 1, active
  await callApp(c, "features/tabs.js", "activateTab", { tab: 0 });
  assert.equal(await callApp(c, MOVE, "movePaneToTab", { pane: b }, { tab: 1 }), true);
  assert.deepEqual((await tabInfo(c, 0)).keys, [a]);
  const dest = await tabInfo(c, 1);
  assert.deepEqual(dest.keys, [target, b]);
  assert.equal(dest.rootDir, "row");
  assert.equal(dest.rootRatio, 0.5);
  assert.equal(dest.focus, b);
  assert.equal(await activeTabIndex(c), 1, "the destination tab is active");
  const moved = await paneInfo(c, b);
  assert.equal(moved.keep, b);
  assert.equal(moved.wsOpen, true);
  assert.equal(moved.termFocused, true);
  await c.shot("move-into-split");
});

test("movePaneToTab closes a source tab it empties without disposing the pane", async () => {
  const a = await loneTab();
  const target = await loneTab(); // tab 1, active
  await callApp(c, "features/tabs.js", "activateTab", { tab: 0 });
  assert.equal(await callApp(c, MOVE, "movePaneToTab", { pane: a }, { tab: 1 }), true);
  assert.equal(await tabCount(c), 1, "the emptied source tab is gone");
  assert.deepEqual((await tabInfo(c, 0)).keys, [target, a]);
  const moved = await paneInfo(c, a);
  assert.equal(moved.closed, false);
  assert.equal(moved.wsOpen, true);
  assert.equal(moved.keep, a);
});

for (const [edge, dir, first] of /** @type {const} */ ([
  ["left", "row", "moved"],
  ["top", "col", "moved"],
  ["right", "row", "target"],
  ["bottom", "col", "target"],
])) {
  test(`movePaneBeside ${edge} inside one tab splits that side, focuses the pane and saves once`, async () => {
    const [a, b] = await splitTab();
    // Move the pane that is not focused, so focus visibly follows the move.
    await callApp(c, "features/panes.js", "focusPane", { pane: a });
    await recordLayoutWrites(c);
    assert.equal(await callApp(c, MOVE, "movePaneBeside", { pane: b }, { pane: a }, edge), true);
    const tab = await tabInfo(c, 0);
    assert.deepEqual(tab.keys, first === "moved" ? [b, a] : [a, b]);
    assert.deepEqual(tab.domKeys, tab.keys);
    assert.equal(tab.rootDir, dir);
    assert.equal(tab.rootRatio, 0.5);
    assert.equal(tab.focus, b);
    const moved = await paneInfo(c, b);
    assert.equal(moved.focused, true);
    assert.equal(moved.termFocused, true);
    assert.equal(tab.label, `${moved.label} +1`, "the tab label follows the focused pane");
    assert.equal((await groupInfo(c)).length, 1);
    assert.deepEqual(await layoutWrites(c), [[tab.keys]], "one layout write listing the new order");
  });
}

test("a move that changes a tab's first pane regroups the tab", async () => {
  const [a, b] = await splitTab("alpha");
  const other = await loneTab("beta");
  assert.ok(other);
  assert.equal((await groupInfo(c)).length, 2, "alpha and beta groups");
  // Give the second pane of the alpha tab the beta workspace, then put it first.
  await patchPane(c, b, { dir: await paneDir(c, other) });
  assert.equal(await callApp(c, MOVE, "movePaneBeside", { pane: b }, { pane: a }, "left"), true);
  const groups = await groupInfo(c);
  assert.equal(groups.length, 1, "the alpha group is gone");
  assert.equal(groups[0]?.count, 2, "both tabs are in the beta group");
});

test("a lone pane moved out of the active tab writes the layout once and never lists a pane in two tabs", async () => {
  const a = await loneTab();
  const target = await loneTab();
  await callApp(c, "features/tabs.js", "activateTab", { tab: 0 });
  await recordLayoutWrites(c);
  assert.equal(await callApp(c, MOVE, "movePaneToTab", { pane: a }, { tab: 1 }), true);
  const writes = await layoutWrites(c);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], [[target, a]]);
  assertNoPaneInTwoTabs(writes);
});

test("a pane moved out of a split in the active tab writes the layout once and never lists a pane in two tabs", async () => {
  const [a, b] = await splitTab();
  const target = await loneTab();
  await callApp(c, "features/tabs.js", "activateTab", { tab: 0 });
  await recordLayoutWrites(c);
  assert.equal(await callApp(c, MOVE, "movePaneToTab", { pane: b }, { tab: 1 }), true);
  const writes = await layoutWrites(c);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], [[a], [target, b]]);
  assertNoPaneInTwoTabs(writes);
});

test("a lone pane moved from an inactive tab into the active tab writes once and ends focused", async () => {
  const a = await loneTab();
  const target = await loneTab(); // tab 1, active
  await recordLayoutWrites(c);
  assert.equal(await callApp(c, MOVE, "movePaneBeside", { pane: a }, { pane: target }, "right"), true);
  const writes = await layoutWrites(c);
  assert.equal(writes.length, 1);
  assertNoPaneInTwoTabs(writes);
  assert.equal(await tabCount(c), 1);
  const tab = await tabInfo(c, 0);
  assert.deepEqual(tab.keys, [target, a]);
  assert.equal(tab.focus, a);
  assert.equal((await paneInfo(c, a)).termFocused, true);
  assert.equal((await groupInfo(c))[0]?.count, 1, "the group shows one tab");
});

test("a pane moved from an inactive split tab into the active tab writes once and ends focused", async () => {
  const [a, b] = await splitTab();
  const target = await loneTab(); // tab 1, active
  await recordLayoutWrites(c);
  assert.equal(await callApp(c, MOVE, "movePaneBeside", { pane: b }, { pane: target }, "right"), true);
  const writes = await layoutWrites(c);
  assert.equal(writes.length, 1);
  assertNoPaneInTwoTabs(writes);
  assert.deepEqual((await tabInfo(c, 0)).keys, [a]);
  assert.deepEqual((await tabInfo(c, 1)).keys, [target, b]);
  assert.equal((await tabInfo(c, 1)).focus, b);
  assert.equal(await activeTabIndex(c), 1);
  assert.equal((await paneInfo(c, b)).termFocused, true);
  assert.equal((await groupInfo(c))[0]?.count, 2);
});

test("moveTabInGroup reorders inside the group, keeps group order across a reload and reports no change", async () => {
  await openShell(c, "alpha"); // A1
  await openShell(c, "beta"); // B1
  await openShell(c, "alpha"); // A2
  const groupsBefore = await groupInfo(c);
  assert.equal(groupsBefore.length, 2);
  const keys = await tabKeys(c);
  const [a1, b1, a2] = keys;
  assert.equal(keys.length, 3);
  assert.deepEqual(await stripOrder(c), [[a1, a2], [b1]]);
  assert.equal(await callApp(c, "features/tab-groups.js", "moveTabInGroup", { tab: 0 }, 1), true);
  assert.deepEqual(await stripOrder(c), [[a2, a1], [b1]], "alpha's strip order is now A2, A1");
  assert.deepEqual(await tabKeys(c), [a2, b1, a1], "the group's own slots were rewritten, B stays in the middle");
  assert.equal(
    await callApp(c, "features/tab-groups.js", "moveTabInGroup", { tab: 0 }, 0),
    false,
    "A2 is already first",
  );
  assert.equal(
    await callApp(c, "features/tab-groups.js", "moveTabInGroup", { tab: 1 }, 0),
    false,
    "a tab alone in its group",
  );
  await callApp(c, "features/persistence.js", "saveLayout");
  await c.page.reload();
  await until("the tabs to be restored", async () => (await tabCount(c)) === 3);
  assert.deepEqual(await tabKeys(c), [a2, b1, a1], "the saved order is the new order");
  assert.deepEqual(
    (await groupInfo(c)).map((g) => g.path),
    groupsBefore.map((g) => g.path),
    "alpha is still the first group",
  );
});

test("moves that are not allowed return false and change nothing", async () => {
  const [a, b] = await splitTab();
  const before = await tabInfo(c, 0);
  await recordLayoutWrites(c);
  assert.equal(await callApp(c, MOVE, "movePaneBeside", { pane: b }, { pane: b }, "left"), false, "a pane onto itself");
  assert.equal(await callApp(c, MOVE, "movePaneBeside", { pane: b }, { pane: a }, "center"), false, "not an edge");
  assert.equal(await callApp(c, MOVE, "movePaneBeside", { pane: b }, { pane: a }, "middle"), false, "an unknown edge");
  assert.equal(await callApp(c, MOVE, "movePaneToTab", { pane: b }, { tab: 0 }), false, "the pane's own tab");
  assert.equal(await callApp(c, MOVE, "swapWith", { pane: a }, { pane: a }), false, "a pane with itself");
  await patchPane(c, b, { server: true });
  assert.equal(await callApp(c, MOVE, "movePaneToNewTab", { pane: b }), false, "a server pane");
  assert.equal(await callApp(c, MOVE, "movePaneBeside", { pane: a }, { pane: b }, "left"), false, "onto a server pane");
  await patchPane(c, b, { server: false, closed: true });
  assert.equal(await callApp(c, MOVE, "movePaneToNewTab", { pane: b }), false, "a closed pane");
  await patchPane(c, b, { closed: false });
  assert.deepEqual(await tabInfo(c, 0), before);
  assert.equal(await tabCount(c), 1);
  assert.deepEqual(await layoutWrites(c), [], "nothing was saved");
});
