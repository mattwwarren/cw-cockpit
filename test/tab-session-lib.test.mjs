import assert from "node:assert/strict";
import { test } from "node:test";
import { closeWarning } from "../public/lib/tab-close.js";
import { cleanTabName, TAB_NAME_MAX } from "../public/lib/tab-name.js";
import { isNewlineKey, NEWLINE_INPUT } from "../public/lib/terminal-keys.js";

const key = (over = {}) => ({
  key: "Enter",
  shiftKey: true,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  isComposing: false,
  ...over,
});

test("cleanTabName trims, folds whitespace and drops control characters", () => {
  assert.equal(cleanTabName("  billing   refactor \n"), "billing refactor");
  assert.equal(cleanTabName("a\u0007b"), "ab");
});

test("cleanTabName answers null for nothing to show, so the automatic name returns", () => {
  for (const empty of ["", "   ", "\u0007", null, undefined, 7, {}]) assert.equal(cleanTabName(empty), null);
});

test("cleanTabName caps the length", () => {
  assert.equal(cleanTabName("x".repeat(TAB_NAME_MAX + 5))?.length, TAB_NAME_MAX);
});

test("only a plain Shift+Enter is the new-line key", () => {
  assert.equal(isNewlineKey(key()), true);
  assert.equal(isNewlineKey(key({ shiftKey: false })), false);
  assert.equal(isNewlineKey(key({ key: "a" })), false);
  for (const held of ["ctrlKey", "altKey", "metaKey"]) assert.equal(isNewlineKey(key({ [held]: true })), false);
  assert.equal(isNewlineKey(key({ isComposing: true })), false, "an IME composition keeps its Enter");
});

test("the new-line key sends what Alt+Enter sends", () => {
  assert.equal(NEWLINE_INPUT, "\u001b\r");
});

test("closeWarning names what is running, without repeats", () => {
  const warning = closeWarning(["npm", "claude", "npm"]);
  assert.match(warning.body, /npm, claude\./);
  assert.doesNotMatch(warning.body, /npm, claude, npm/);
});

test("closeWarning shortens a long list", () => {
  assert.match(closeWarning(["a", "b", "c", "d", "e", "f"]).body, /a, b, c, d and 2 more\./);
});

test("closeWarning says so when the check failed", () => {
  assert.match(closeWarning(null).body, /could not check/i);
});
