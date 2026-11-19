import assert from "node:assert/strict";
import { test } from "node:test";
import { paneMenuModel, tabMenuModel } from "../public/lib/move-menu.js";

const tabs = [
  { id: "t1", label: "Shell · alpha", hint: "alpha" },
  { id: "t2", label: "Shell · alpha", hint: "beta" },
];
const siblings = [
  { id: "p1", label: "Shell · one" },
  { id: "p2", label: "Shell · two" },
];

test("a pane alone in its tab cannot move to a new tab and has nothing to swap with", () => {
  const model = paneMenuModel({ alone: true, siblings: [], tabs });
  assert.deepEqual(model[0], {
    action: "new-tab",
    label: "Move to new tab",
    hint: "already alone in its tab",
    disabled: true,
  });
  assert.deepEqual(
    model.filter((e) => e.action === "to-tab").map((e) => e.id),
    ["t1", "t2"],
    "it can still move into another tab",
  );
  assert.equal(
    model.some((e) => e.action === "swap"),
    false,
  );
});

test("a pane with siblings can move to a new tab and swap with each sibling", () => {
  const model = paneMenuModel({ alone: false, siblings, tabs: [] });
  assert.deepEqual(model[0], { action: "new-tab", label: "Move to new tab" });
  assert.deepEqual(
    model.filter((e) => e.action === "swap"),
    [
      { action: "swap", id: "p1", label: "Shell · one", section: "Swap with" },
      { action: "swap", id: "p2", label: "Shell · two", section: "Swap with" },
    ],
  );
  assert.equal(
    model.some((e) => e.action === "to-tab"),
    false,
    "no other tab, no Move to tab entries",
  );
});

test("every other tab gets a Move to tab entry carrying its hint, with no cap", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, label: "Shell", hint: `dir-${i}` }));
  const entries = paneMenuModel({ alone: false, siblings, tabs: many }).filter((e) => e.action === "to-tab");
  assert.equal(entries.length, 30);
  assert.deepEqual(entries[7], { action: "to-tab", id: "t7", label: "Shell", hint: "dir-7", section: "Move to tab" });
});

test("entries come in order: new tab, then Move to tab, then Swap with", () => {
  const model = paneMenuModel({ alone: false, siblings, tabs });
  assert.deepEqual(
    model.map((e) => e.action),
    ["new-tab", "to-tab", "to-tab", "swap", "swap"],
  );
});

const RENAME = { action: "rename", label: "Rename…" };

test("tabMenuModel disables Move left at the first tab and Move right at the last", () => {
  assert.deepEqual(tabMenuModel({ index: 0, count: 3 }), [
    { action: "left", label: "Move left", disabled: true },
    { action: "right", label: "Move right" },
    RENAME,
  ]);
  assert.deepEqual(tabMenuModel({ index: 1, count: 3 }), [
    { action: "left", label: "Move left" },
    { action: "right", label: "Move right" },
    RENAME,
  ]);
  assert.deepEqual(tabMenuModel({ index: 2, count: 3 }), [
    { action: "left", label: "Move left" },
    { action: "right", label: "Move right", disabled: true },
    RENAME,
  ]);
});

test("tabMenuModel disables both moves for a tab alone in its group, and Rename stays available", () => {
  assert.deepEqual(
    tabMenuModel({ index: 0, count: 1 }).map((e) => e.disabled),
    [true, true, undefined],
  );
});
