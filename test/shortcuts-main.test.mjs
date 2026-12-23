// The live shortcut table's two halves: main-scope keys as the main process started with them
// (withMainKeys), app-scope keys from the current file on top (withAppKeys).
import assert from "node:assert/strict";
import { test } from "node:test";
import { mainBindingsById, resolveKeybindings } from "../public/lib/keybindings.js";
import { matchShortcut, SHORTCUTS, withAppKeys, withMainKeys } from "../public/lib/shortcuts.js";

/** @typedef {import("../public/lib/shortcuts.js").Shortcut} Shortcut */

const both = (/** @type {string} */ accelerator) => ({ linux: accelerator, mac: accelerator });
const byId = (/** @type {Shortcut[]} */ list, /** @type {string} */ id) => {
  const found = list.find((s) => s.id === id);
  assert.ok(found, id);
  return found;
};
/** The table main has after starting with these overrides. */
const startedWith = (/** @type {unknown} */ overrides) =>
  withMainKeys(mainBindingsById(resolveKeybindings(overrides).shortcuts));

test("mainBindingsById has the main-scope shortcuts only, with the alternates still in effect", () => {
  const defaults = mainBindingsById(SHORTCUTS);
  assert.deepEqual(
    Object.keys(defaults),
    SHORTCUTS.filter((s) => s.scope === "main").map((s) => s.id),
  );
  const zoomIn = byId(SHORTCUTS, "zoom-in");
  assert.deepEqual(defaults["zoom-in"], { keys: zoomIn.keys, alternates: zoomIn.alternates });
  assert.deepEqual(defaults.quit, { keys: byId(SHORTCUTS, "quit").keys });
});

test("withMainKeys replaces the keys and the alternates of main-scope shortcuts only", () => {
  const live = withMainKeys({ "zoom-in": { keys: both("Control+Alt+K") }, "new-tab": { keys: both("Control+Alt+J") } });
  const zoomIn = byId(live, "zoom-in");
  assert.deepEqual(zoomIn.keys, both("Control+Alt+K"));
  assert.equal("alternates" in zoomIn, false, "the default alternates went with the default key");
  assert.equal(zoomIn.repeat, true, "everything else is the registry's");
  assert.deepEqual(byId(live, "new-tab"), byId(SHORTCUTS, "new-tab"));

  const alternates = { mac: ["Command+Plus"] };
  assert.deepEqual(byId(withMainKeys({ "zoom-in": { keys: both(""), alternates } }), "zoom-in").alternates, alternates);
});

test("without bindings withMainKeys is the registry", () => {
  assert.deepEqual(withMainKeys(), SHORTCUTS);
  assert.deepEqual(startedWith({}), SHORTCUTS);
});

test("withAppKeys keeps the main keys of the table it is given", () => {
  const base = startedWith({ quit: both("Control+Alt+J"), "zoom-in": null });
  const live = withAppKeys({ "new-note": both("Control+Alt+K"), quit: both("Control+Alt+M") }, base);
  assert.deepEqual(byId(live, "new-note").keys, both("Control+Alt+K"));
  for (const id of ["quit", "zoom-in"]) assert.deepEqual(byId(live, id), byId(base, id), id);
});

test("an app key that main still owns is unbound until the restart, on that platform only", () => {
  // The file has moved quit off Ctrl+Q and given Ctrl+Q to a new note; main still quits on it.
  const note = byId(withAppKeys({ "new-note": { linux: "Control+Q", mac: "Control+Alt+K" } }), "new-note");
  assert.deepEqual(note.keys, { linux: "", mac: "Control+Alt+K" });
  const onMac = byId(withAppKeys({ "new-note": { linux: "Control+Alt+K", mac: "Command+Q" } }), "new-note");
  assert.deepEqual(onMac.keys, { linux: "Control+Alt+K", mac: "" });
});

test("a key main has as an alternate, or in another spelling, is owned too", () => {
  for (const linux of ["Control+Shift+=", "Shift+Ctrl+=", "Control+Plus"]) {
    const live = withAppKeys({ "new-note": { linux, mac: "" } });
    assert.equal(byId(live, "new-note").keys.linux, "", linux);
  }
});

test("a key main started without is free for an app shortcut", () => {
  const live = withAppKeys({ "new-note": both("Control+Q") }, startedWith({ quit: both("Control+Alt+J") }));
  const event = { key: "q", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false };
  assert.equal(matchShortcut(event, "linux", live)?.id, "new-note");
});

test("only main holds on to its keys: an app shortcut may take one that another app shortcut gave up", () => {
  const before = withAppKeys({ "new-tab": both("Control+Alt+K") });
  const live = withAppKeys({ "new-tab": both("Control+Alt+J"), "new-note": both("Control+Alt+K") }, before);
  assert.deepEqual(byId(live, "new-note").keys, both("Control+Alt+K"));
  assert.deepEqual(byId(live, "new-tab").keys, both("Control+Alt+J"));
});
