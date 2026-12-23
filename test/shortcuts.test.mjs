import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acceleratorLabel,
  bindingsOf,
  fromElectronInput,
  matchShortcut,
  SHORTCUTS,
  shortcutHelpText,
  violatesProtectedKeys,
  withAppKeys,
} from "../public/lib/shortcuts.js";

const key = (name, mods = {}) => ({
  key: name,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});
const byId = (id) => SHORTCUTS.find((s) => s.id === id);
/** @type {("linux" | "mac")[]} */
const PLATFORMS = ["linux", "mac"];

test("no two shortcuts share an id, and none share keys on the same platform", () => {
  assert.equal(new Set(SHORTCUTS.map((s) => s.id)).size, SHORTCUTS.length);
  for (const platform of PLATFORMS) {
    const seen = new Map();
    for (const s of SHORTCUTS) {
      for (const keys of bindingsOf(s, platform)) {
        assert.ok(!seen.has(keys), `${platform}: ${s.id} and ${seen.get(keys)} both use ${keys}`);
        seen.set(keys, s.id);
      }
    }
  }
});

test("no registered shortcut shadows a protected terminal key", () => {
  for (const s of SHORTCUTS) assert.equal(violatesProtectedKeys(s), false, `${s.id} violates a protected key`);
});

test("Show squad board uses the app shortcut on both desktop platforms", () => {
  const shortcut = byId("show-squad-board");
  assert.equal(shortcut.scope, "app");
  assert.equal(shortcut.label, "Show squad board");
  assert.equal(shortcut.keys.linux, "Control+Shift+O");
  assert.equal(shortcut.keys.mac, "Command+Shift+O");
});

test("violatesProtectedKeys flags exactly the protected terminal keys", () => {
  const bind = (keys) => ({ keys: { linux: keys, mac: "" } });
  for (const bad of [
    "Control+W",
    "Control+R",
    "Control+C",
    "Alt+B",
    "Escape",
    "Esc",
    "Tab",
    "Shift+Tab",
    "Up",
    "Home",
    "PageDown",
    "F5",
    "Control+F5",
    "Control+[",
    "Control+]",
    "Control+\\",
  ])
    assert.equal(violatesProtectedKeys(bind(bad)), true, `${bad} should violate`);
  for (const ok of [
    "Control+Q",
    "Control+Alt+R",
    "Control+Shift+W",
    "Control+Tab",
    "Control+Shift+Tab",
    "Control+PageDown",
    "Control+PageUp",
    "Control+1",
    "Control+,",
    "Control+=",
    "F11",
  ])
    assert.equal(violatesProtectedKeys(bind(ok)), false, `${ok} should be allowed`);
});

test("violatesProtectedKeys also checks alternates", () => {
  assert.equal(
    violatesProtectedKeys({ keys: { linux: "Control+Q", mac: "" }, alternates: { linux: ["Alt+B"] } }),
    true,
  );
  assert.equal(violatesProtectedKeys({ keys: { linux: "Control+Q", mac: "" }, alternates: { mac: ["F5"] } }), true);
  assert.equal(
    violatesProtectedKeys({ keys: { linux: "Control+=", mac: "" }, alternates: { linux: ["Control+Plus"] } }),
    false,
  );
});

test("zoom: Ctrl+=, Ctrl++ (shifted = and plain +), Ctrl+NumpadAdd all zoom in", () => {
  const ctrl = { ctrlKey: true };
  assert.equal(matchShortcut(key("=", ctrl), "linux")?.id, "zoom-in");
  assert.equal(matchShortcut({ ...key("+", { ...ctrl, shiftKey: true }), code: "Equal" }, "linux")?.id, "zoom-in");
  assert.equal(matchShortcut({ ...key("=", { ...ctrl, shiftKey: true }), code: "Equal" }, "linux")?.id, "zoom-in");
  assert.equal(matchShortcut({ ...key("+", ctrl), code: "BracketRight" }, "linux")?.id, "zoom-in"); // layouts with an unshifted +
  assert.equal(matchShortcut({ ...key("+", ctrl), code: "NumpadAdd" }, "linux")?.id, "zoom-in");
  assert.equal(matchShortcut({ ...key("+", { metaKey: true, shiftKey: true }), code: "Equal" }, "mac")?.id, "zoom-in");
});

test("zoom: Ctrl+- and Ctrl+NumpadSubtract zoom out, Ctrl+0 and Ctrl+Numpad0 reset", () => {
  const ctrl = { ctrlKey: true };
  assert.equal(matchShortcut({ ...key("-", ctrl), code: "Minus" }, "linux")?.id, "zoom-out");
  assert.equal(matchShortcut({ ...key("-", ctrl), code: "NumpadSubtract" }, "linux")?.id, "zoom-out");
  assert.equal(matchShortcut({ ...key("0", ctrl), code: "Digit0" }, "linux")?.id, "zoom-reset");
  assert.equal(matchShortcut({ ...key("0", ctrl), code: "Numpad0" }, "linux")?.id, "zoom-reset");
});

test("Help and the menu show only the primary zoom binding", () => {
  assert.match(shortcutHelpText("linux"), /Zoom In — Ctrl\+=\n/);
  assert.equal(acceleratorLabel(/** @type {*} */ (byId("zoom-in")), "linux"), "Ctrl+=");
});

test("violatesProtectedKeys also checks the macOS binding", () => {
  assert.equal(violatesProtectedKeys({ keys: { linux: "Control+Shift+W", mac: "Alt+B" } }), true);
  assert.equal(violatesProtectedKeys({ keys: { linux: "", mac: "Command+W" } }), false);
});

test("every binding the UX conventions name is in the registry", () => {
  /** @type {Record<string, string>} */
  const expected = {
    "next-tab": "Control+Tab",
    "previous-tab": "Control+Shift+Tab",
    "next-tab-alt": "Control+PageDown",
    "previous-tab-alt": "Control+PageUp",
    "goto-last-tab": "Control+9",
    "new-tab": "Control+Shift+T",
    "close-tab": "Control+Shift+W",
    quit: "Control+Q",
    restart: "Control+Alt+R",
    "zoom-in": "Control+=",
    "zoom-out": "Control+-",
    "zoom-reset": "Control+0",
    "edit-launchers": "Control+,",
  };
  for (let n = 1; n <= 8; n++) expected[`goto-tab-${n}`] = `Control+${n}`;
  for (const [id, keys] of Object.entries(expected)) assert.equal(byId(id)?.keys.linux, keys, id);
  assert.equal(byId("quit")?.scope, "main");
  assert.equal(byId("restart")?.scope, "main");
  assert.equal(byId("next-tab")?.scope, "app");
});

test("every command the desktop menu had is still a registry entry", () => {
  const ids = [
    "new-tab",
    "close-tab",
    "edit-launchers",
    "edit-servers",
    "toggle-workspace",
    "toggle-servers",
    "split-right",
    "split-down",
    "close-pane",
    "start-server",
    "copy",
    "next-tab",
    "previous-tab",
    "undo",
    "redo",
    "cut",
    "paste",
    "select-all",
    "reload",
    "zoom-reset",
    "zoom-in",
    "zoom-out",
    "fullscreen",
    "devtools",
    "quit",
    "minimize",
    "close-window",
    "show-shortcuts",
  ];
  for (const id of ids) assert.ok(byId(id), `missing ${id}`);
  assert.equal(
    SHORTCUTS.some((s) => /alt\+f4/i.test(s.keys.linux) || /alt\+f4/i.test(s.keys.mac)),
    false,
    "Alt+F4 is owned by the OS",
  );
});

test("matchShortcut matches by accelerator on the platform", () => {
  assert.equal(matchShortcut(key("Tab", { ctrlKey: true }), "linux")?.id, "next-tab");
  assert.equal(matchShortcut(key("Tab", { ctrlKey: true, shiftKey: true }), "linux")?.id, "previous-tab");
  assert.equal(matchShortcut(key("PageDown", { ctrlKey: true }), "linux")?.id, "next-tab-alt");
  assert.equal(matchShortcut(key("q", { ctrlKey: true }), "linux")?.id, "quit");
  assert.equal(matchShortcut(key("Q", { ctrlKey: true }), "linux")?.id, "quit");
  assert.equal(matchShortcut(key("r", { ctrlKey: true, altKey: true }), "linux")?.id, "restart");
  assert.equal(matchShortcut(key("9", { ctrlKey: true }), "linux")?.id, "goto-last-tab");
  assert.equal(matchShortcut(key("=", { ctrlKey: true }), "linux")?.id, "zoom-in");
  assert.equal(matchShortcut(key("T", { ctrlKey: true, shiftKey: true }), "linux")?.id, "new-tab");
  assert.equal(matchShortcut(key("q", { metaKey: true }), "mac")?.id, "quit");
  assert.equal(matchShortcut(key("q", { metaKey: true }), "linux"), null);
});

test("matchShortcut reads shifted punctuation from the physical key", () => {
  assert.equal(
    matchShortcut({ ...key("<", { ctrlKey: true, shiftKey: true }), code: "Comma" }, "linux")?.id,
    "edit-servers",
  );
  assert.equal(matchShortcut({ ...key(",", { ctrlKey: true }), code: "Comma" }, "linux")?.id, "edit-launchers");
});

test("matchShortcut finds Ctrl+Q on a non-Latin layout through the physical key", () => {
  assert.equal(matchShortcut({ ...key("й", { ctrlKey: true }), code: "KeyQ" }, "linux")?.id, "quit");
});

test("matchShortcut leaves terminal input alone", () => {
  assert.equal(matchShortcut(key("q"), "linux"), null);
  assert.equal(matchShortcut(key("c", { ctrlKey: true }), "linux"), null);
  assert.equal(matchShortcut(key("w", { ctrlKey: true }), "linux"), null);
  assert.equal(matchShortcut(key("x", { altKey: true }), "linux"), null);
  assert.equal(matchShortcut(key("Tab"), "linux"), null);
  assert.equal(matchShortcut(key("Escape"), "linux"), null);
  assert.equal(matchShortcut(key("q", { ctrlKey: true, altKey: true }), "linux"), null);
});

test("matchShortcut accepts process.platform and navigator.platform spellings", () => {
  assert.equal(matchShortcut(key("q", { metaKey: true }), "darwin")?.id, "quit");
  assert.equal(matchShortcut(key("q", { metaKey: true }), "MacIntel")?.id, "quit");
  assert.equal(matchShortcut(key("q", { ctrlKey: true }), "win32")?.id, "quit");
  assert.equal(matchShortcut(key("q", { ctrlKey: true }), "Linux x86_64")?.id, "quit");
});

test("fromElectronInput adapts a before-input-event input", () => {
  const event = fromElectronInput({ key: "q", code: "KeyQ", control: true, shift: false, alt: false, meta: false });
  assert.equal(matchShortcut(event, "linux")?.id, "quit");
});

test("acceleratorLabel is human text per platform", () => {
  assert.equal(acceleratorLabel(/** @type {*} */ (byId("next-tab")), "linux"), "Ctrl+Tab");
  assert.equal(acceleratorLabel(/** @type {*} */ (byId("restart")), "linux"), "Ctrl+Alt+R");
  assert.equal(acceleratorLabel(/** @type {*} */ (byId("quit")), "mac"), "Cmd+Q");
  assert.equal(acceleratorLabel(/** @type {*} */ (byId("minimize")), "linux"), "");
});

test("help text lists every bound shortcut once, from the registry", () => {
  const text = shortcutHelpText("linux");
  for (const s of SHORTCUTS) {
    if (!s.keys.linux) continue;
    if (/^goto-tab-[2-7]$/.test(s.id)) continue; // a run of digits is abbreviated as 1…8
    assert.ok(text.includes(acceleratorLabel(s, "linux")), `help text is missing ${s.id}`);
  }
  assert.match(text, /Quit\W+Ctrl\+Q/);
  assert.match(text, /Restart Cockpit\W+Ctrl\+Alt\+R/);
  assert.ok(!text.includes("&"), "mnemonic markers must not leak into help text");
  assert.match(text, /Ctrl\+C/); // the protected-keys note
  assert.match(text, /Servers drawer's tabs/, "Ctrl+Tab inside the Servers drawer cycles server tabs");
  assert.match(text, /editor, Ctrl\+S saves/);
});

test("Open file leaves Ctrl+O to terminal programs", () => {
  assert.equal(matchShortcut(key("o", { ctrlKey: true }), "linux")?.id, undefined);
  assert.equal(matchShortcut(key("o", { ctrlKey: true, altKey: true }), "linux")?.id, "open-file");
  assert.equal(matchShortcut(key("o", { metaKey: true }), "mac")?.id, "open-file");
});

const both = (keys) => ({ linux: keys, mac: keys });
/** The Help line that starts with `label`, or undefined. */
const helpLine = (label, bindings) =>
  shortcutHelpText("linux", withAppKeys(bindings))
    .split("\n")
    .find((line) => line.startsWith(`${label} — `));

test("matchShortcut matches the list it is given: the new key, not the default it replaced", () => {
  const live = withAppKeys({ "next-tab": both("Control+Alt+K"), "toggle-servers": both("") });
  assert.equal(matchShortcut(key("k", { ctrlKey: true, altKey: true }), "linux", live)?.id, "next-tab");
  assert.equal(matchShortcut(key("Tab", { ctrlKey: true }), "linux", live), null);
  assert.equal(matchShortcut(key("J", { ctrlKey: true, shiftKey: true }), "linux", live), null, "unbound");
  assert.equal(matchShortcut(key("PageDown", { ctrlKey: true }), "linux", live)?.id, "next-tab-alt");
  // Without a list it is still the registry.
  assert.equal(matchShortcut(key("Tab", { ctrlKey: true }), "linux")?.id, "next-tab");
  assert.equal(matchShortcut(key("k", { ctrlKey: true, altKey: true }), "linux"), null);
});

test("matchShortcut parses a list once, not on every key press", () => {
  let reads = 0;
  const counted = SHORTCUTS.map((s) => ({
    ...s,
    get keys() {
      reads++;
      return s.keys;
    },
  }));
  matchShortcut(key("a"), "linux", counted);
  const first = reads;
  assert.ok(first > 0);
  matchShortcut(key("b"), "linux", counted);
  assert.equal(reads, first);
});

test("withAppKeys replaces app-scope keys only", () => {
  const live = withAppKeys({ "new-note": both("Control+Alt+K"), quit: both("Control+Alt+J") });
  const changed = live.filter((s, i) => s.keys !== SHORTCUTS[i]?.keys);
  assert.deepEqual(changed, [{ ...byId("new-note"), keys: both("Control+Alt+K") }]);
  assert.deepEqual(withAppKeys(undefined), SHORTCUTS);
  assert.deepEqual(withAppKeys({}), SHORTCUTS);
});

test("no app-scope shortcut has alternates, so replacing its keys replaces every binding it has", () => {
  assert.deepEqual(
    SHORTCUTS.filter((s) => s.scope === "app" && s.alternates).map((s) => s.id),
    [],
  );
});

test("Help shows a rebound key and has no line for an unbound shortcut", () => {
  const bindings = { "new-note": both("Control+Alt+K"), "toggle-servers": both(""), "goto-last-tab": both("") };
  assert.equal(helpLine("New Scratch Note", bindings), "New Scratch Note — Ctrl+Alt+K");
  assert.equal(helpLine("Toggle Servers", bindings), undefined);
  assert.equal(helpLine("Go to Last Tab", bindings), undefined);
  assert.equal(shortcutHelpText("linux", withAppKeys({})), shortcutHelpText("linux"));
});

test("Help lists the shortcuts that are in no menu once, under Window", () => {
  const sections = shortcutHelpText("linux").split("\n\n");
  const listing = sections.filter((section) => section.includes("Go to Last Tab — "));
  assert.deepEqual(
    listing.map((section) => section.split("\n")[0]),
    ["Window"],
  );
});

test("Help keeps the line of an unbound shortcut whose alias is still bound", () => {
  assert.equal(helpLine("Next Tab", { "next-tab": both("") }), "Next Tab — Ctrl+PageDown");
  const first = helpLine("Go to Tab 1…8", { "goto-tab-1": both("") });
  assert.equal(first, "Go to Tab 1…8 — Ctrl+2, Ctrl+3, Ctrl+4, Ctrl+5, Ctrl+6, Ctrl+7, Ctrl+8");
});

test("Help abbreviates the go-to-tab run only while every key in it is the default", () => {
  assert.equal(helpLine("Go to Tab 1…8", {}), "Go to Tab 1…8 — Ctrl+1…Ctrl+8");
  assert.equal(
    helpLine("Go to Tab 1…8", { "goto-tab-3": both("Control+Alt+K") }),
    "Go to Tab 1…8 — Ctrl+1, Ctrl+2, Ctrl+Alt+K, Ctrl+4, Ctrl+5, Ctrl+6, Ctrl+7, Ctrl+8",
  );
  assert.equal(
    helpLine("Go to Tab 1…8", { "goto-tab-3": both("") }),
    "Go to Tab 1…8 — Ctrl+1, Ctrl+2, Ctrl+4, Ctrl+5, Ctrl+6, Ctrl+7, Ctrl+8",
  );
});
