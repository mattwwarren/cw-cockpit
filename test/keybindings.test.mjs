// The effective-keybinding rules (public/lib/keybindings.js): what an override may be, what it replaces,
// and what falls back to the default when it is refused.
import assert from "node:assert/strict";
import { test } from "node:test";
import { acceleratorProblem, resolveKeybindings } from "../public/lib/keybindings.js";
import { SHORTCUT_IDS } from "../public/lib/shortcut-ids.js";
import {
  bindingsOf,
  PROTECTED_TERMINAL_KEYS,
  parseAccelerator,
  SHORTCUTS,
  violatesProtectedKeys,
} from "../public/lib/shortcuts.js";

/** @type {("linux" | "mac")[]} */
const PLATFORMS = ["linux", "mac"];
const defaultOf = (id) => SHORTCUTS.find((s) => s.id === id);
const pick = (result, id) => result.shortcuts.find((s) => s.id === id);
const codes = (result) => result.problems.map((p) => p.code);

/** A complete problem record, on new-note unless said otherwise. */
const problem = (code, value, text, { id = "new-note", platform = null, other = null } = {}) => ({
  id,
  platform,
  code,
  value,
  other,
  message: `${["keybindings", id, platform].filter((part) => part !== null).join(".")}: ${text}`,
});

/** Every shortcut except `changed` is the registry's own object. */
function assertDefaultsExcept(result, changed = []) {
  assert.deepEqual(
    result.shortcuts.map((s) => s.id),
    SHORTCUTS.map((s) => s.id),
  );
  for (const [i, s] of result.shortcuts.entries()) {
    if (!changed.includes(s.id)) assert.equal(s, SHORTCUTS[i], `${s.id} should be the default object`);
  }
}

test("no overrides: every entry is the registry's own object and there are no problems", () => {
  for (const overrides of [undefined, {}, { "new-note": {} }, { "new-note": undefined, nope: undefined }]) {
    const result = resolveKeybindings(overrides);
    assert.deepEqual(result.problems, []);
    assert.notEqual(result.shortcuts, SHORTCUTS);
    assertDefaultsExcept(result);
  }
});

test("an override changes its own platform only and never the registry", () => {
  const before = structuredClone(SHORTCUTS);
  const linux = resolveKeybindings({ "new-note": { linux: "Control+Alt+K" } });
  assert.deepEqual(linux.problems, []);
  assert.deepEqual(pick(linux, "new-note"), {
    ...defaultOf("new-note"),
    keys: { linux: "Control+Alt+K", mac: "Command+Shift+N" },
  });
  assertDefaultsExcept(linux, ["new-note"]);

  const mac = resolveKeybindings({ "new-note": { mac: "Command+Alt+K" } });
  assert.deepEqual(mac.problems, []);
  assert.deepEqual(pick(mac, "new-note").keys, { linux: "Control+Shift+N", mac: "Command+Alt+K" });
  assertDefaultsExcept(mac, ["new-note"]);
  assert.deepEqual(SHORTCUTS, before);
});

const ZOOM_LINUX = ["Control+=", "Control+Shift+=", "Control+Plus"];
const ZOOM_MAC = ["Command+=", "Command+Shift+=", "Command+Plus"];
for (const { name, entry, linux, mac, alternates } of [
  {
    name: "an absent platform keeps its primary and alternates",
    entry: { mac: "Command+Alt+K" },
    linux: ZOOM_LINUX,
    mac: ["Command+Alt+K"],
    alternates: { linux: ZOOM_LINUX.slice(1) },
  },
  {
    name: '"" unbinds that platform only',
    entry: { linux: "" },
    linux: [],
    mac: ZOOM_MAC,
    alternates: { mac: ZOOM_MAC.slice(1) },
  },
  { name: "null unbinds both platforms", entry: null, linux: [], mac: [], alternates: undefined },
  {
    name: "an override replaces that platform's alternates",
    entry: { linux: "Control+Alt+K" },
    linux: ["Control+Alt+K"],
    mac: ZOOM_MAC,
    alternates: { mac: ZOOM_MAC.slice(1) },
  },
  {
    name: "an override equal to the default still replaces the alternates",
    entry: { linux: "Control+=" },
    linux: ["Control+="],
    mac: ZOOM_MAC,
    alternates: { mac: ZOOM_MAC.slice(1) },
  },
]) {
  test(`zoom-in: ${name}`, () => {
    const result = resolveKeybindings({ "zoom-in": entry });
    const zoom = pick(result, "zoom-in");
    assert.deepEqual(result.problems, []);
    assert.deepEqual(bindingsOf(zoom, "linux"), linux);
    assert.deepEqual(bindingsOf(zoom, "mac"), mac);
    assert.deepEqual(zoom.alternates, alternates);
    assert.equal("alternates" in zoom, alternates !== undefined);
    assertDefaultsExcept(result, ["zoom-in"]);
  });
}

test("unknown ids are reported and change nothing, including names on Object.prototype", () => {
  const entry = { linux: "Control+Alt+K" };
  for (const id of ["nope", "toString", "__proto__"]) {
    const result = resolveKeybindings(JSON.parse(`{${JSON.stringify(id)}: ${JSON.stringify(entry)}}`));
    assert.deepEqual(result.problems, [problem("unknown_id", entry, "unknown shortcut id", { id })]);
    assertDefaultsExcept(result);
  }
});

test("a keybindings block that is not an object is one problem and all defaults", () => {
  for (const value of [null, [], "x", 3]) {
    const result = resolveKeybindings(value);
    assert.deepEqual(result.problems, [
      problem("not_an_object", value, "must be an object of shortcut id to {linux, mac} or null", { id: null }),
    ]);
    assertDefaultsExcept(result);
  }
});

test("an entry that is neither an object nor null is refused", () => {
  for (const value of ["Control+K", [], false]) {
    const result = resolveKeybindings({ "new-note": value });
    assert.deepEqual(result.problems, [
      problem("invalid_entry", value, 'must be an object with "linux" and "mac" strings, or null'),
    ]);
    assertDefaultsExcept(result);
  }
});

test("an unknown platform is reported and the valid one beside it still applies", () => {
  const result = resolveKeybindings({ "new-note": { windows: "Control+K", linux: "Control+Alt+K" } });
  assert.deepEqual(result.problems, [
    problem("unknown_platform", "windows", 'unknown key "windows" (expected linux, mac)'),
  ]);
  assert.equal(pick(result, "new-note").keys.linux, "Control+Alt+K");
});

test("a platform value that is not a string is refused and that column keeps its default", () => {
  for (const value of [5, null]) {
    const result = resolveKeybindings({ "new-note": { linux: value, mac: "Command+Alt+K" } });
    assert.deepEqual(result.problems, [problem("not_a_string", value, "must be a string", { platform: "linux" })]);
    assert.deepEqual(pick(result, "new-note").keys, { linux: "Control+Shift+N", mac: "Command+Alt+K" });
  }
});

const JOIN = 'write modifiers and one key joined by "+" (the + key is "Plus")';
const NO_SHIFT = "this key cannot be matched together with Shift";
for (const [value, detail] of [
  ["+", JOIN],
  ["Control++", JOIN],
  ["Control+", JOIN],
  ["Hyper+K", "unknown modifier"],
  ["CommandOrControl+K", "unknown modifier"],
  ["AltGr+K", "unknown modifier"],
  [" Control+Alt+K", "unknown modifier"],
  ["Control+Control+K", "a modifier is repeated"],
  ["Ctrl+Control+Alt+K", "a modifier is repeated"],
  ["Control", "unsupported key"],
  ["Control+Banana", "unsupported key"],
  ["Control+constructor", "unsupported key"],
  ["Control+Space", "unsupported key"],
  ["Control+<", "unsupported key"],
  ["Space", "unsupported key"],
  [" ", "unsupported key"],
  ["Control+Shift+1", NO_SHIFT],
  ...["'", "`", "[", "]", "\\", "Plus"].map((key) => [`Control+Shift+${key}`, NO_SHIFT]),
]) {
  test(`grammar: ${JSON.stringify(value)} is not a valid key combination`, () => {
    const reason = `is not a valid key combination: ${detail}`;
    assert.deepEqual(acceleratorProblem(value), { code: "invalid_accelerator", reason });
    const result = resolveKeybindings({ "new-note": { linux: value } });
    assert.deepEqual(result.problems, [
      problem("invalid_accelerator", value, `${JSON.stringify(value)} ${reason}`, { platform: "linux" }),
    ]);
    assertDefaultsExcept(result);
  });
}

test('acceleratorProblem("") is invalid: unbinding is the resolver\'s business', () => {
  assert.equal(acceleratorProblem("")?.code, "invalid_accelerator");
});

test("an accepted override is stored in the registry's own spelling", () => {
  for (const [value, linux, mac] of [
    ["shift+ctrl+alt+k", "Control+Alt+Shift+K", "Control+Alt+Shift+K"],
    ["shift+ctrl+u", "Control+Shift+U", "Control+Shift+U"],
    ["Ctrl+Alt+return", "Control+Alt+Enter", "Control+Alt+Enter"],
    ["cmd+k", "Super+K", "Command+K"],
    ["option+meta+ctrl+pgup", "Control+Super+Alt+PageUp", "Control+Command+Alt+PageUp"],
    ["Control+Alt+ArrowLeft", "Control+Alt+Left", "Control+Alt+Left"],
    ["Control+Alt+esc", "Control+Alt+Escape", "Control+Alt+Escape"],
    ["Control+Alt+plus", "Control+Alt+Plus", "Control+Alt+Plus"],
    ["Control+Shift+/", "Control+Shift+/", "Control+Shift+/"],
    ["Control+f11", "Control+F11", "Control+F11"],
  ]) {
    const result = resolveKeybindings({ "new-note": { linux: value, mac: value } });
    assert.deepEqual(result.problems, [], value);
    assert.deepEqual(pick(result, "new-note").keys, { linux, mac }, value);
  }
});

test("every named key keeps its canonical spelling", () => {
  const named = "Plus Tab Enter Escape Backspace Delete Insert Home End PageUp PageDown Up Down Left Right F11";
  for (const key of [...named.split(" "), ..."AMZ059,.=-/;'`[]\\"]) {
    const value = `Control+Alt+${key}`;
    const result = resolveKeybindings({ "new-note": { linux: value } });
    assert.equal(pick(result, "new-note").keys.linux, value);
  }
});

test("a chord without Control or Command is refused, because typing must reach the terminal", () => {
  for (const value of ["k", "1", "Enter", "Shift+K", "Shift+Enter", "Shift+F11", "Delete"]) {
    for (const platform of PLATFORMS) {
      const result = resolveKeybindings({ "new-note": { [platform]: value } });
      assert.deepEqual(result.problems, [
        problem(
          "missing_modifier",
          value,
          `${JSON.stringify(value)} needs Control or Command so that typing still reaches the terminal (only F11 may be bound alone)`,
          { platform },
        ),
      ]);
      assertDefaultsExcept(result);
    }
  }
});

test("bare F11 is allowed once fullscreen gives it up", () => {
  const free = resolveKeybindings({ fullscreen: { linux: "" }, "new-note": { linux: "F11" } });
  assert.deepEqual(free.problems, []);
  assert.equal(pick(free, "new-note").keys.linux, "F11");

  const taken = resolveKeybindings({ "new-note": { linux: "F11" } });
  assert.deepEqual(
    taken.problems.map((p) => [p.code, p.other]),
    [["duplicate_key", "fullscreen"]],
  );
  assertDefaultsExcept(taken);
});

test("every protected terminal key is refused on both platforms", () => {
  const letters = [..."abcdefghijklmnopqrstuvwxyz"];
  const bare = ["Escape", "Esc", "Tab", "Up", "Down", "Left", "Right", "Home", "End", "PageUp", "PageDown"];
  const samples = [
    ...letters.filter((c) => c !== "q").map((c) => `Control+${c}`),
    ...["[", "]", "\\"].map((c) => `Control+${c}`),
    ...[...letters, ..."0123456789"].map((c) => `Alt+${c}`),
    ...bare.flatMap((k) => [k, `Shift+${k}`]),
    ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`).filter((k) => k !== "F11"),
    "Control+F5",
  ];
  for (const { rule, matches } of PROTECTED_TERMINAL_KEYS) {
    assert.ok(
      samples.some((s) => matches(parseAccelerator(s))),
      `no sample covers: ${rule}`,
    );
  }
  for (const value of samples) {
    assert.equal(violatesProtectedKeys({ keys: { linux: value, mac: "" } }), true, value);
    const { rule } = PROTECTED_TERMINAL_KEYS.find((r) => r.matches(parseAccelerator(value)));
    for (const platform of PLATFORMS) {
      const result = resolveKeybindings({ "new-note": { [platform]: value } });
      assert.deepEqual(result.problems, [
        problem("protected_key", value, `${JSON.stringify(value)} is a protected terminal key (${rule})`, { platform }),
      ]);
      assertDefaultsExcept(result);
    }
  }
});

const duplicate = (id, platform, value, other) =>
  problem("duplicate_key", value, `${JSON.stringify(value)} is already used by "${other}"`, { id, platform, other });

test("an override that collides with another shortcut's default or alternate loses, however it is spelled", () => {
  for (const [platform, value, other] of [
    ["linux", "Control+Shift+T", "new-tab"],
    ["linux", "shift+ctrl+t", "new-tab"],
    ["linux", "Control+Plus", "zoom-in"],
    ["mac", "Command+Shift+T", "new-tab"],
    ["mac", "meta+plus", "zoom-in"],
  ]) {
    const result = resolveKeybindings({ "new-note": { [platform]: value } });
    assert.deepEqual(result.problems, [duplicate("new-note", platform, value, other)]);
    assertDefaultsExcept(result);
  }
});

test("a rejected column does not take the accepted one with it", () => {
  const result = resolveKeybindings({ "zoom-out": { linux: "Control+Shift+T", mac: "Command+Alt+K" } });
  assert.deepEqual(result.problems, [duplicate("zoom-out", "linux", "Control+Shift+T", "new-tab")]);
  assert.deepEqual(pick(result, "zoom-out").keys, { linux: "Control+-", mac: "Command+Alt+K" });
});

test("a rejected override gives the shortcut its alternates back", () => {
  const result = resolveKeybindings({ "zoom-in": { linux: "Control+Shift+T" } });
  assert.deepEqual(result.problems, [duplicate("zoom-in", "linux", "Control+Shift+T", "new-tab")]);
  assert.deepEqual(bindingsOf(pick(result, "zoom-in"), "linux"), ZOOM_LINUX);
});

test("a key is free once its owner moved away", () => {
  const alternate = resolveKeybindings({
    "zoom-in": { linux: "Control+=" },
    "new-note": { linux: "Control+Plus" },
  });
  assert.deepEqual(alternate.problems, []);
  assert.equal(pick(alternate, "new-note").keys.linux, "Control+Plus");

  const swap = resolveKeybindings({
    "new-tab": { linux: "Control+Shift+N" },
    "new-note": { linux: "Control+Shift+T" },
  });
  assert.deepEqual(swap.problems, []);
  assert.equal(pick(swap, "new-tab").keys.linux, "Control+Shift+N");
  assert.equal(pick(swap, "new-note").keys.linux, "Control+Shift+T");
});

test("two overrides on one free chord both revert, in registry order whatever the input order", () => {
  const result = resolveKeybindings({ "new-note": { linux: "Control+Alt+K" }, "new-tab": { linux: "Ctrl+Alt+k" } });
  assert.deepEqual(result.problems, [
    duplicate("new-tab", "linux", "Ctrl+Alt+k", "new-note"),
    duplicate("new-note", "linux", "Control+Alt+K", "new-tab"),
  ]);
  assertDefaultsExcept(result);
});

test("the same chord on linux for one id and on mac for another is no conflict", () => {
  const result = resolveKeybindings({ "new-note": { linux: "Control+Alt+K" }, "new-tab": { mac: "Control+Alt+K" } });
  assert.deepEqual(result.problems, []);
  assert.equal(pick(result, "new-note").keys.linux, "Control+Alt+K");
  assert.equal(pick(result, "new-tab").keys.mac, "Control+Alt+K");
});

test("two unbound shortcuts do not collide", () => {
  assert.deepEqual(resolveKeybindings({ "new-note": null, "new-tab": null }).problems, []);
});

test("a default restored by a refusal takes its key back from an override", () => {
  const refused = resolveKeybindings({ "new-tab": { linux: "Control+W" }, "new-note": { linux: "Control+Shift+T" } });
  assert.deepEqual(codes(refused), ["protected_key", "duplicate_key"]);
  assert.deepEqual(refused.problems[1], duplicate("new-note", "linux", "Control+Shift+T", "new-tab"));
  assertDefaultsExcept(refused);

  const cascade = resolveKeybindings({
    "close-tab": { linux: "Control+Shift+T" },
    "new-tab": { linux: "Control+Alt+K" },
    "new-note": { linux: "Control+Alt+K" },
  });
  assert.deepEqual(cascade.problems, [
    duplicate("new-tab", "linux", "Control+Alt+K", "new-note"),
    duplicate("new-note", "linux", "Control+Alt+K", "new-tab"),
    duplicate("close-tab", "linux", "Control+Shift+T", "new-tab"),
  ]);
  assertDefaultsExcept(cascade);
});

test("the shipped defaults satisfy the override rules and are already in canonical form", () => {
  for (const platform of PLATFORMS) {
    const owners = new Map();
    for (const s of SHORTCUTS) {
      for (const binding of bindingsOf(s, platform)) {
        assert.equal(acceleratorProblem(binding), null, `${s.id} ${platform} ${binding}`);
        const signature = JSON.stringify(parseAccelerator(binding));
        assert.ok(!owners.has(signature), `${s.id} and ${owners.get(signature)} both use ${binding} on ${platform}`);
        owners.set(signature, s.id);
      }
      const result = resolveKeybindings({ [s.id]: { [platform]: s.keys[platform] } });
      assert.deepEqual(result.problems, [], `${s.id} ${platform}`);
      assert.deepEqual(pick(result, s.id).keys, s.keys);
    }
  }
});

test("every shortcut resolves, has a string for both platforms, and can be unbound", () => {
  const { shortcuts } = resolveKeybindings();
  assert.deepEqual(
    shortcuts.map((s) => s.id),
    SHORTCUTS.map((s) => s.id),
  );
  for (const s of shortcuts) {
    for (const platform of PLATFORMS) assert.equal(typeof s.keys[platform], "string", `${s.id} ${platform}`);
  }
  for (const id of SHORTCUT_IDS) {
    const result = resolveKeybindings({ [id]: null });
    assert.deepEqual(result.problems, [], id);
    assert.deepEqual(pick(result, id).keys, { linux: "", mac: "" });
  }
});
