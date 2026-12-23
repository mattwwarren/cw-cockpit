// Editing the config's `keybindings` block (public/lib/keybinding-edit.js) and what the editor's rows say
// about it (public/lib/keybinding-rows.js).
import assert from "node:assert/strict";
import { test } from "node:test";
import { canReset, removeEntry, resetBinding, setBinding } from "../public/lib/keybinding-edit.js";
import {
  bindingText,
  heldUntilRestart,
  isUnbound,
  rowProblems,
  shortcutGroups,
  shortcutName,
} from "../public/lib/keybinding-rows.js";
import { keysById, mainBindingsById, resolveKeybindings } from "../public/lib/keybindings.js";
import { SHORTCUT_IDS } from "../public/lib/shortcut-ids.js";
import { SHORTCUTS, withAppKeys, withMainKeys } from "../public/lib/shortcuts.js";

const byId = (/** @type {string} */ id) => {
  const found = SHORTCUTS.find((s) => s.id === id);
  assert.ok(found, id);
  return found;
};

test("setBinding writes one platform and keeps everything else, in place", () => {
  const block = { "new-tab": { mac: "Command+K", linux: "Control+Alt+J" }, "close-tab": null };
  const before = structuredClone(block);
  const next = setBinding(block, "new-tab", "linux", "Control+Alt+K");
  assert.equal(
    JSON.stringify(next),
    '{"new-tab":{"mac":"Command+K","linux":"Control+Alt+K"},"close-tab":null}',
    "the order of the file is kept, so an edit undone by hand is not a change",
  );
  assert.deepEqual(block, before, "the input is not changed");
  assert.deepEqual(setBinding(undefined, "new-tab", "mac", "Command+K"), { "new-tab": { mac: "Command+K" } });
});

test("setBinding on a null entry keeps the other platform unbound; bad shapes are replaced", () => {
  assert.deepEqual(setBinding({ quit: null }, "quit", "linux", "Control+Alt+J"), {
    quit: { linux: "Control+Alt+J", mac: "" },
  });
  assert.deepEqual(setBinding({ quit: "Control+K" }, "quit", "mac", "Command+J"), { quit: { mac: "Command+J" } });
  for (const block of [null, "x", ["x"]]) {
    assert.deepEqual(setBinding(block, "quit", "linux", ""), { quit: { linux: "" } });
  }
  assert.deepEqual(setBinding({ quit: { windows: "x", mac: "Command+J" } }, "quit", "linux", ""), {
    quit: { mac: "Command+J", linux: "" },
  });
});

test("resetBinding drops this platform and an entry it leaves empty", () => {
  const both = { "new-tab": { linux: "Control+Alt+K", mac: "Command+K" }, quit: null };
  const before = structuredClone(both);
  assert.deepEqual(resetBinding(both, "new-tab", "linux"), { "new-tab": { mac: "Command+K" }, quit: null });
  assert.deepEqual(both, before, "the input is not changed");
  assert.deepEqual(resetBinding({ "new-tab": { linux: "x", windows: "y" } }, "new-tab", "linux"), {});
  assert.deepEqual(resetBinding({ quit: null }, "quit", "linux"), { quit: { mac: "" } }, "the other stays unbound");
  assert.deepEqual(resetBinding({ quit: null }, "quit", "mac"), { quit: { linux: "" } });
  assert.deepEqual(resetBinding({ quit: "Control+K" }, "quit", "linux"), {});
  assert.deepEqual(resetBinding("x", "quit", "linux"), {});
});

test("removeEntry drops one id, whatever it is called", () => {
  const block = JSON.parse('{"__proto__": {}, "nope": 1, "quit": null}');
  assert.deepEqual(Object.keys(removeEntry(block, "__proto__")), ["nope", "quit"]);
  assert.deepEqual(Object.keys(removeEntry(block, "nope")), ["__proto__", "quit"]);
});

test("canReset: true whenever Reset would change the entry", () => {
  for (const [entry, expected] of /** @type {const} */ ([
    [null, true],
    ["Control+K", true],
    [["x"], true],
    [{ linux: "Control+Alt+K" }, true],
    [{ linux: "" }, true],
    [{ windows: "x" }, true],
    [{ mac: "Command+K" }, false],
    [{}, false],
    [undefined, false],
  ])) {
    assert.equal(canReset({ quit: entry }, "quit", "linux"), expected, JSON.stringify(entry));
  }
  for (const block of [undefined, null, "x"]) assert.equal(canReset(block, "quit", "linux"), false);
});

test("every shortcut has one row, in a menu group, with a name of its own", () => {
  const groups = shortcutGroups();
  assert.deepEqual(
    groups.map((g) => g.menu),
    ["File", "Edit", "View", "Terminal", "Window", "Help"],
  );
  const ids = groups.flatMap((g) => g.shortcuts.map((s) => s.id));
  assert.deepEqual([...ids].sort(), [...SHORTCUT_IDS].sort());
  assert.equal(new Set(SHORTCUTS.map(shortcutName)).size, SHORTCUTS.length, "distinct names");
  assert.ok(groups.find((g) => g.menu === "Window")?.shortcuts.some((s) => s.id === "goto-tab-1"));
  for (const [id, name] of [
    ["new-tab", "New Tab"],
    ["next-tab", "Next Tab"],
    ["next-tab-alt", "Next Tab (alternate)"],
    ["goto-tab-1", "Go to Tab 1"],
    ["goto-tab-8", "Go to Tab 8"],
    ["goto-last-tab", "Go to Last Tab"],
  ]) {
    assert.equal(shortcutName(byId(id ?? "")), name);
  }
});

test("bindingText shows the draft as a label, whether or not it may be bound", () => {
  const text = (/** @type {unknown} */ entry, /** @type {"linux" | "mac"} */ platform = "linux") =>
    bindingText({ "new-note": entry }, byId("new-note"), platform);
  assert.equal(text(undefined), "Ctrl+Shift+N", "the default");
  assert.equal(text({ mac: "Command+K" }), "Ctrl+Shift+N", "the other platform does not count");
  assert.equal(text({ linux: "Control+Alt+K" }), "Ctrl+Alt+K");
  assert.equal(text({ linux: "alt+ctrl+k" }), "Ctrl+Alt+K", "a hand-written spelling");
  assert.equal(text({ mac: "Command+Alt+K" }, "mac"), "Cmd+Option+K");
  assert.equal(text({ linux: "Control+C" }), "Ctrl+C", "refused, still shown");
  assert.equal(text({ linux: "Control+Space" }), "Ctrl+Space");
  assert.equal(text({ linux: "Hyper+K" }), "Hyper+K", "not even readable: as written");
  assert.equal(text({ linux: 5 }), "5");
  assert.equal(text({ linux: null }), "null");
  assert.equal(text("Control+K"), '"Control+K"', "an entry of the wrong shape is shown as it is in the file");
  for (const entry of [null, { linux: "" }]) {
    assert.equal(text(entry), "Not bound");
    assert.equal(isUnbound({ "new-note": entry }, byId("new-note"), "linux"), true);
  }
  assert.equal(isUnbound({}, byId("new-note"), "linux"), false);
  assert.equal(bindingText({}, byId("minimize"), "linux"), "Not bound");
  assert.equal(isUnbound({}, byId("minimize"), "linux"), true);
  assert.equal(bindingText("x", byId("new-note"), "linux"), "Ctrl+Shift+N", "a bad block has no draft values");
});

const rowsOf = (/** @type {unknown} */ block, /** @type {"linux" | "mac"} */ platform = "linux") =>
  Object.fromEntries(rowProblems(block, platform).rows);

test("a clash is named on both rows", () => {
  assert.deepEqual(rowsOf({ "new-tab": { linux: "Control+Shift+N" } }), {
    "new-tab": ['"Control+Shift+N" is already used by New Scratch Note'],
    "new-note": ['New Tab also uses "Control+Shift+N"'],
  });
});

test("two overrides that clash each name the other once", () => {
  assert.deepEqual(rowsOf({ "new-tab": { linux: "Control+Alt+K" }, "new-note": { linux: "Control+Alt+K" } }), {
    "new-tab": ['"Control+Alt+K" is already used by New Scratch Note'],
    "new-note": ['"Control+Alt+K" is already used by New Tab'],
  });
});

test("a problem in the other platform's binding names the platform", () => {
  assert.deepEqual(rowsOf({ "new-tab": { mac: "Command+Shift+N" } }), {
    "new-tab": ['macOS: "Command+Shift+N" is already used by New Scratch Note'],
    "new-note": ['macOS: New Tab also uses "Command+Shift+N"'],
  });
  const [problem = ""] = rowsOf({ "new-tab": { linux: "Control+C" } }, "mac")["new-tab"] ?? [];
  assert.match(problem, /^Linux: "Control\+C" is a protected terminal key/);
});

test("two clashes between the same rows on different platforms are both named on both", () => {
  assert.deepEqual(rowsOf({ "new-tab": { linux: "Control+Shift+N" }, "new-note": { mac: "Command+Shift+T" } }), {
    "new-tab": [
      '"Control+Shift+N" is already used by New Scratch Note',
      'macOS: New Scratch Note also uses "Command+Shift+T"',
    ],
    "new-note": ['New Tab also uses "Control+Shift+N"', 'macOS: "Command+Shift+T" is already used by New Tab'],
  });
});

test("problems of an entry's shape are on its row; an unknown id and a bad block are apart", () => {
  const { rows, orphans, block } = rowProblems({ quit: 5, nope: null, "new-tab": { windows: "x" } }, "linux");
  assert.deepEqual(Object.fromEntries(rows), {
    quit: ['Must be an object with "linux" and "mac" strings, or null'],
    "new-tab": ['Unknown key "windows" (expected linux, mac)'],
  });
  assert.deepEqual(orphans, [{ id: "nope", message: 'Unknown shortcut id "nope"' }]);
  assert.equal(block, null);

  const bad = rowProblems("x", "linux");
  assert.equal(bad.rows.size + bad.orphans.length, 0);
  assert.match(bad.block ?? "", /^The keybindings block must be an object of shortcut id/);
  assert.deepEqual(rowProblems(undefined, "linux"), { rows: new Map(), orphans: [], block: null });
});

const startedWith = (/** @type {unknown} */ overrides) =>
  withMainKeys(mainBindingsById(resolveKeybindings(overrides).shortcuts));

test("an app shortcut given a key main still holds is named with its holder, as the dispatcher leaves it out", () => {
  const live = startedWith({});
  const block = {
    quit: { linux: "Control+Alt+J" },
    "new-note": { linux: "Control+Q" },
    "zoom-in": { linux: "" },
    "new-tab": { linux: "Control+Plus" },
    "close-tab": { linux: "Control+Alt+K" },
  };
  const held = heldUntilRestart(block, live, "linux");
  assert.deepEqual(Object.fromEntries(held), { "new-note": "Quit", "new-tab": "Zoom In" });
  const page = withAppKeys(keysById(resolveKeybindings(block).shortcuts), live);
  for (const id of ["new-note", "new-tab", "close-tab"]) {
    assert.equal(page.find((s) => s.id === id)?.keys.linux === "", held.has(id), id);
  }
});

test("a key main gave up at the last start is not held; a clash is a problem, not a wait", () => {
  const moved = { quit: { linux: "Control+Alt+J" }, "new-note": { linux: "Control+Q" } };
  assert.equal(heldUntilRestart(moved, startedWith(moved), "linux").size, 0);
  assert.equal(heldUntilRestart({ "new-note": { linux: "Control+Q" } }, startedWith({}), "linux").size, 0);
  assert.equal(heldUntilRestart(moved, startedWith({}), "mac").size, 0, "the other platform is not affected");
});

test("a default key that main took at the last start is held until the restart that gives it back", () => {
  const live = startedWith({ quit: { linux: "Control+Shift+T" }, "new-tab": null });
  assert.deepEqual(Object.fromEntries(heldUntilRestart({}, live, "linux")), { "new-tab": "Quit" });
});
