import assert from "node:assert/strict";
import { test } from "node:test";
import { dropIndex, gotoIndex, nextIndex, shiftIndex } from "../public/lib/tab-order.js";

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

test("shiftIndex moves by delta and clamps at both ends without wrapping", () => {
  assert.equal(shiftIndex(4, 1, 1), 2);
  assert.equal(shiftIndex(4, 1, -1), 0);
  assert.equal(shiftIndex(4, 3, 1), 3);
  assert.equal(shiftIndex(4, 0, -1), 0);
  assert.equal(shiftIndex(4, 2, 10), 3);
});

test("shiftIndex returns an out-of-range index, or any index with no tabs, unchanged", () => {
  assert.equal(shiftIndex(4, -1, 1), -1);
  assert.equal(shiftIndex(4, 4, -1), 4);
  assert.equal(shiftIndex(0, 2, 1), 2);
  assert.equal(shiftIndex(-1, 0, -1), 0);
});

test("dropIndex counts the centres strictly left of the pointer", () => {
  assert.equal(dropIndex([10, 30, 50], 0), 0);
  assert.equal(dropIndex([10, 30, 50], 35), 2);
  assert.equal(dropIndex([10, 30, 50], 30), 1, "a centre exactly under the pointer is not left of it");
  assert.equal(dropIndex([10, 30, 50], 99), 3);
});

test("dropIndex counts duplicate centres each, and an empty list gives 0", () => {
  assert.equal(dropIndex([20, 20, 20], 25), 3);
  assert.equal(dropIndex([], 25), 0);
});
