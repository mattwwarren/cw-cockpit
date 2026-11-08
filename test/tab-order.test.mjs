import assert from "node:assert/strict";
import { test } from "node:test";
import { gotoIndex, nextIndex } from "../public/lib/tab-order.js";

test("nextIndex wraps in both directions", () => {
  assert.equal(nextIndex(3, 2, 1), 0);
  assert.equal(nextIndex(3, 0, -1), 2);
  assert.equal(nextIndex(3, 0, 1), 1);
  assert.equal(nextIndex(3, 2, -1), 1);
});

test("nextIndex with no current tab starts at the matching end; with no tabs it is -1", () => {
  assert.equal(nextIndex(3, -1, 1), 0);
  assert.equal(nextIndex(3, -1, -1), 2);
  assert.equal(nextIndex(0, -1, 1), -1);
});

test("gotoIndex: 1-8 are positional, 9 is the last tab, anything out of range is null", () => {
  assert.equal(gotoIndex(3, 1), 0);
  assert.equal(gotoIndex(3, 3), 2);
  assert.equal(gotoIndex(3, 9), 2);
  assert.equal(gotoIndex(12, 9), 11);
  assert.equal(gotoIndex(12, 8), 7);
  assert.equal(gotoIndex(3, 5), null);
  assert.equal(gotoIndex(0, 1), null);
  assert.equal(gotoIndex(0, 9), null);
  assert.equal(gotoIndex(3, 0), null);
  assert.equal(gotoIndex(3, 10), null);
});
