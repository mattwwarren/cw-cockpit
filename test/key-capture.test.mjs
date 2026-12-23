// What a key press means to the shortcut editor's capture control (public/lib/key-capture.js).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readCapture } from "../public/lib/key-capture.js";
import { acceleratorProblem } from "../public/lib/keybindings.js";
import { matchShortcut, SHORTCUTS } from "../public/lib/shortcuts.js";

/**
 * A keydown. The key and code pairs below were logged from the app's own renderer (Electron 45 under Xvfb),
 * except where a comment says a pair is from the UI Events specification.
 * @param {string} chord  modifiers joined by "+", or ""
 * @param {string} key
 * @param {string} code
 */
const press = (chord, key, code, extra = {}) => ({
  key,
  code,
  ctrlKey: chord.includes("Control"),
  shiftKey: chord.includes("Shift"),
  altKey: chord.includes("Alt"),
  metaKey: chord.includes("Meta"),
  repeat: false,
  isComposing: false,
  ...extra,
});
const set = (/** @type {string} */ accelerator) => ({ kind: "set", accelerator });

test("a combination becomes the accelerator the registry would write, on each platform", () => {
  for (const [event, linux, mac = linux] of /** @type {const} */ ([
    [press("Control+Alt", "K", "KeyK"), "Control+Alt+K"],
    [press("Control+Alt", "k", "KeyK"), "Control+Alt+K"],
    [press("Control+Shift", "N", "KeyN"), "Control+Shift+N"],
    [press("Meta", "K", "KeyK"), "Super+K", "Command+K"],
    [press("Control+Meta+Alt+Shift", "K", "KeyK"), "Control+Super+Alt+Shift+K", "Control+Command+Alt+Shift+K"],
    [press("Control", "=", "Equal"), "Control+="],
    [press("Control+Shift", "+", "Equal"), "Control+Shift+="],
    [press("Control+Shift", "<", "Comma"), "Control+Shift+,"],
    [press("Control", "+", "NumpadAdd"), "Control+Plus"],
    [press("Control", "Tab", "Tab"), "Control+Tab"],
    [press("Control+Shift", "Tab", "Tab"), "Control+Shift+Tab"],
    [press("Control", "PageDown", "PageDown"), "Control+PageDown"],
    [press("Control", "ArrowUp", "ArrowUp"), "Control+Up"],
    [press("", "F11", "F11"), "F11"],
    // A Russian layout (from the specification: the harness has a US layout only).
    [press("Control+Alt", "й", "KeyQ"), "Control+Alt+Q"],
  ])) {
    assert.deepEqual(readCapture(event, "linux"), set(linux));
    assert.deepEqual(readCapture(event, "mac"), set(mac));
    // What is captured is what the dispatcher matches.
    for (const [platform, accelerator] of /** @type {const} */ ([
      ["linux", linux],
      ["mac", mac],
    ])) {
      assert.equal(acceleratorProblem(accelerator), null, accelerator);
      const shortcut = { .../** @type {any} */ (SHORTCUTS[0]), keys: { linux: accelerator, mac: accelerator } };
      assert.equal(matchShortcut(event, platform, [shortcut]), shortcut, `${accelerator} on ${platform}`);
    }
  }
});

test("a key that may not be bound is still captured, so its problem can be shown", () => {
  for (const [event, accelerator, code] of /** @type {const} */ ([
    [press("Control", "s", "KeyS"), "Control+S", "protected_key"],
    [press("", "k", "KeyK"), "K", "missing_modifier"],
    [press("Control+Shift", "!", "Digit1"), "Control+Shift+!", "invalid_accelerator"],
    [press("Control+Shift", "{", "BracketLeft"), "Control+Shift+{", "invalid_accelerator"],
    [press("Control", " ", "Space"), "Control+Space", "invalid_accelerator"],
    [press("", " ", "Space"), "Space", "invalid_accelerator"],
    // From the specification: a media key. Its name is kept as the browser spells it.
    [press("Control", "AudioVolumeUp", "AudioVolumeUp"), "Control+AudioVolumeUp", "invalid_accelerator"],
  ])) {
    assert.deepEqual(readCapture(event, "linux"), set(accelerator));
    assert.equal(acceleratorProblem(accelerator)?.code, code, accelerator);
  }
});

test("only the bare keys are commands: Esc cancels, Backspace and Delete unbind", () => {
  assert.deepEqual(readCapture(press("", "Escape", "Escape"), "linux"), { kind: "cancel" });
  for (const key of ["Backspace", "Delete"]) {
    assert.deepEqual(readCapture(press("", key, key), "linux"), { kind: "unbind" });
  }
  for (const modifier of ["Control", "Shift", "Alt", "Meta"]) {
    for (const key of ["Escape", "Backspace", "Delete"]) {
      assert.equal(readCapture(press(modifier, key, key), "linux").kind, "set", `${modifier}+${key}`);
    }
  }
});

test("Tab and Shift+Tab leave; Tab with another modifier is a combination", () => {
  for (const modifier of ["", "Shift"]) {
    assert.deepEqual(readCapture(press(modifier, "Tab", "Tab"), "linux"), { kind: "leave" });
  }
  for (const modifier of ["Control", "Alt", "Meta"]) {
    assert.equal(readCapture(press(modifier, "Tab", "Tab"), "linux").kind, "set", modifier);
  }
});

test("a held key, an input method and a modifier alone are ignored, whatever the key", () => {
  assert.deepEqual(readCapture(press("Control+Alt", "K", "KeyK", { repeat: true }), "linux"), { kind: "ignore" });
  assert.deepEqual(readCapture(press("", "Tab", "Tab", { repeat: true }), "linux"), { kind: "ignore" });
  assert.deepEqual(readCapture(press("", "Escape", "Escape", { isComposing: true }), "linux"), { kind: "ignore" });
  for (const key of ["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "NumLock"]) {
    assert.deepEqual(readCapture(press("Control", key, ""), "linux"), { kind: "ignore" }, key);
  }
  // From the specification: Xvfb cannot produce these.
  for (const key of ["Dead", "Process", "Unidentified", "ScrollLock", "OS", "Super", "Hyper", "Fn", "FnLock"]) {
    assert.deepEqual(readCapture(press("Control", key, ""), "linux"), { kind: "ignore" }, key);
  }
});
