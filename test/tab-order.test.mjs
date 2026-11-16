import assert from "node:assert/strict";
import { test } from "node:test";
import { createFocusMode, dropIndex, gotoIndex, nextIndex, shiftIndex } from "../public/lib/tab-order.js";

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

const empty = { unfold: [], fold: [], scheduleIdleIn: null };
const click = { cycling: false };
const cycle = { cycling: true };

test("focus mode: a restored workspace counts as settled, so a switch inside it emits nothing", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  assert.deepEqual(mode.onSwitch("A", click, ["A", "B"]), empty);
  assert.deepEqual(mode.onIdle(["A", "B"]), empty);
  assert.deepEqual(mode.onCycleEnd(["A", "B"]), empty);
});

test("focus mode: a non-cycling switch unfolds the target and schedules the 400 ms settle", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  assert.deepEqual(mode.onSwitch("B", click, ["A"]), { unfold: ["B"], fold: [], scheduleIdleIn: 400 });
  assert.equal(createFocusMode({ settleMs: 250 }).onSwitch("B", click, []).scheduleIdleIn, 250);
});

test("focus mode: idle after a click switch folds every other open group", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  mode.onSwitch("B", click, ["A", "C"]);
  assert.deepEqual(mode.onIdle(["A", "B", "C"]), { unfold: ["B"], fold: ["A", "C"], scheduleIdleIn: null });
  assert.deepEqual(mode.onIdle(["B"]), empty, "settling twice on the same workspace does nothing");
});

test("focus mode: cycling A to B to C only unfolds and never schedules; Ctrl release folds the rest", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  assert.deepEqual(mode.onSwitch("B", cycle, ["A"]), { unfold: ["B"], fold: [], scheduleIdleIn: null });
  assert.deepEqual(mode.onSwitch("C", cycle, ["A", "B"]), { unfold: ["C"], fold: [], scheduleIdleIn: null });
  assert.deepEqual(mode.onSwitch("C", cycle, ["A", "B", "C"]), empty, "a second tab in C changes nothing");
  assert.deepEqual(mode.onCycleEnd(["A", "B", "C"]), { unfold: ["C"], fold: ["A", "B"], scheduleIdleIn: null });
});

test("focus mode: cycling A to B and back to A folds B again, since it was only opened on the way", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  mode.onSwitch("B", cycle, ["A"]);
  mode.onSwitch("A", cycle, ["A", "B"]);
  assert.deepEqual(mode.onCycleEnd(["A", "B"]), { unfold: [], fold: ["B"], scheduleIdleIn: null });
  assert.deepEqual(mode.onCycleEnd(["A"]), empty, "and a second release has nothing left to undo");
});

test("focus mode: clicking A to B and back to A within the idle time folds B again", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  assert.equal(mode.onSwitch("B", click, ["A"]).scheduleIdleIn, 400);
  assert.equal(mode.onSwitch("A", click, ["A", "B"]).scheduleIdleIn, 400, "B is still waiting to be folded back");
  assert.deepEqual(mode.onIdle(["A", "B"]), { unfold: [], fold: ["B"], scheduleIdleIn: null });
});

test("focus mode: cycling back to the settled workspace leaves groups that were already open alone", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  mode.onSwitch("X", cycle, ["A", "X"]); // X was open before the cycle (say, unfolded by hand)
  mode.onSwitch("A", cycle, ["A", "X"]);
  assert.deepEqual(mode.onCycleEnd(["A", "X"]), empty);
});

test("focus mode: a group folded by hand mid-cycle is not folded again, and one opened by hand stays", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  mode.onSwitch("B", cycle, ["A"]);
  mode.onManualToggle("B", false);
  mode.onSwitch("C", cycle, ["A"]);
  mode.onManualToggle("D", true);
  mode.onSwitch("A", cycle, ["A", "C", "D"]);
  assert.deepEqual(mode.onCycleEnd(["A", "C", "D"]), { unfold: [], fold: ["C"], scheduleIdleIn: null });
});

test("focus mode: the idle timer never settles a cycle in progress, only Ctrl's release does", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  mode.onSwitch("B", click, ["A"]);
  mode.onSwitch("C", cycle, ["A", "B"]); // a stale timer from the click must not fold anything
  assert.deepEqual(mode.onIdle(["A", "B", "C"]), empty);
  assert.deepEqual(mode.onCycleEnd(["A", "B", "C"]).fold, ["A", "B"]);
});

test("focus mode: a Ctrl release with no cycle in progress is a no-op, even while a click settle is pending", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  assert.deepEqual(mode.onCycleEnd(["A", "B"]), empty);
  mode.onSwitch("B", click, ["A"]);
  assert.deepEqual(mode.onCycleEnd(["A", "B"]), empty, "the idle timer, not Ctrl, settles a click switch");
  assert.equal(mode.onIdle(["A", "B"]).fold.length, 1);
});

test("focus mode: a switch inside the pending workspace keeps the settle timer running", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  mode.onSwitch("B", click, ["A"]);
  assert.deepEqual(mode.onSwitch("B", click, ["A", "B"]), { unfold: [], fold: [], scheduleIdleIn: 400 });
});

test("focus mode: a cycling switch after a click supersedes the pending idle settle", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  mode.onSwitch("B", click, ["A"]);
  assert.equal(mode.onSwitch("C", cycle, ["A", "B"]).scheduleIdleIn, null);
  assert.deepEqual(mode.onCycleEnd(["A", "B", "C"]).fold, ["A", "B"]);
});

test("focus mode: a manually unfolded group survives same-workspace switches and folds on the next cross-workspace settle", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  mode.onManualToggle("B", true);
  assert.deepEqual(mode.onSwitch("A", click, ["A", "B"]), empty);
  assert.deepEqual(mode.onIdle(["A", "B"]), empty);
  mode.onSwitch("C", click, ["A", "B"]);
  assert.deepEqual(mode.onIdle(["A", "B", "C"]), { unfold: ["C"], fold: ["A", "B"], scheduleIdleIn: null });
});

test("focus mode: a group the operator opens while a settle is pending is not folded by that settle", () => {
  const mode = createFocusMode({ initialWorkspace: "A" });
  mode.onSwitch("C", click, ["A"]);
  mode.onManualToggle("B", true);
  assert.deepEqual(mode.onIdle(["A", "B", "C"]).fold, ["A"]);
  mode.onSwitch("A", click, ["A", "B", "C"]);
  assert.deepEqual(mode.onIdle(["A", "B", "C"]).fold, ["B", "C"], "the protection ended with that settle");
});

test("focus mode: starting with no restored workspace settles the first switch like any other", () => {
  const mode = createFocusMode();
  assert.equal(mode.onSwitch("A", click, []).scheduleIdleIn, 400);
  assert.deepEqual(mode.onIdle(["A"]), { unfold: ["A"], fold: [], scheduleIdleIn: null });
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
