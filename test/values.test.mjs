import assert from "node:assert/strict";
import { test } from "node:test";
import { isObject, plural, pluralNoun } from "../public/lib/values.js";

test("plural counts one as singular and everything else, zero included, as plural", () => {
  assert.equal(plural(1, "problem"), "1 problem");
  assert.equal(plural(0, "problem"), "0 problems");
  assert.equal(plural(2, "tab"), "2 tabs");
  assert.equal(pluralNoun(1, "terminal"), "terminal");
  assert.equal(pluralNoun(5, "terminal"), "terminals");
});

test("isObject accepts plain objects only", () => {
  assert.equal(isObject({}), true);
  assert.equal(isObject({ a: 1 }), true);
  for (const value of [null, undefined, [], [1], "x", 3, true, () => {}]) assert.equal(isObject(value), false);
});
