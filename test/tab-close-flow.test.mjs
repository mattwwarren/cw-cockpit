// closeTabFlow (public/lib/tab-close.js): what closing a tab checks, asks and ends, with the world
// changing while the question is open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { closeTabFlow } from "../public/lib/tab-close.js";

/**
 * A tab whose terminals and their work are scripted. `onAsk` runs while the question is open, so a test
 * can move panes or start work then; `answers` are the operator's replies in order.
 * `onCheck` runs while a check is in flight.
 * @param {{ names: string[] | null, busy?: Record<string, string[]>, answers?: boolean[], failing?: boolean, onAsk?: (world: any, asked: number) => void, onCheck?: (world: any, checked: number) => unknown }} start
 */
function world({ names, busy = {}, answers = [], failing = false, onAsk = () => {}, onCheck = () => {} }) {
  const w = { names, busy, checks: /** @type {string[][]} */ ([]), asked: /** @type {(string[] | null)[]} */ ([]) };
  const ended = /** @type {string[][]} */ ([]);
  const run = closeTabFlow({
    targets: () => w.names,
    check: async (asked) => {
      w.checks.push(asked);
      onCheck(w, w.checks.length);
      if (failing) return null;
      return Object.fromEntries(asked.filter((n) => w.busy[n]).map((n) => [n, w.busy[n] ?? []]));
    },
    ask: async (running) => {
      w.asked.push(running);
      onAsk(w, w.asked.length);
      return answers[w.asked.length - 1] ?? false;
    },
    end: async (names) => {
      ended.push(names);
      return [];
    },
  });
  return { w, ended, run };
}

test("an idle tab ends at once, without a question; an empty one asks nothing at all", async () => {
  const idle = world({ names: ["a", "b"] });
  assert.deepEqual(await idle.run, { outcome: "ended", total: 2, failures: [] });
  assert.deepEqual(idle.w.asked, []);
  assert.deepEqual(idle.ended, [["a", "b"]]);
  const empty = world({ names: [] });
  assert.equal((await empty.run).outcome, "ended");
  assert.deepEqual(empty.w.checks, [], "a Claude-only tab sends no check");
});

test("Keep tab ends nothing", async () => {
  const t = world({ names: ["a"], busy: { a: ["sleep"] }, answers: [false] });
  assert.deepEqual(await t.run, { outcome: "kept" });
  assert.deepEqual(t.w.asked, [["sleep"]]);
  assert.deepEqual(t.ended, []);
});

test("after a yes it checks again; the same terminals still busy (other commands) end without asking twice", async () => {
  const t = world({
    names: ["a"],
    busy: { a: ["make"] },
    answers: [true],
    onAsk: (w) => {
      w.busy.a = ["cc1"];
    },
  });
  assert.equal((await t.run).outcome, "ended");
  assert.equal(t.w.asked.length, 1);
  assert.equal(t.w.checks.length, 2);
});

test("a terminal that was idle when asked and is busy after the yes is asked about", async () => {
  const t = world({
    names: ["a", "b"],
    busy: { b: ["sleep"] },
    answers: [true, false],
    onAsk: (w, n) => {
      if (n === 1) w.busy.a = ["vim"];
    },
  });
  assert.deepEqual(await t.run, { outcome: "kept" });
  assert.deepEqual(t.w.asked, [["sleep"], ["vim", "sleep"]]);
  assert.deepEqual(t.ended, []);
});

test("a pane that joins while it asks is checked before it is ended; one that leaves is not ended", async () => {
  const joinedBusy = world({
    names: ["a"],
    busy: { a: ["sleep"], c: ["htop"] },
    answers: [true, true],
    onAsk: (w, n) => {
      if (n === 1) w.names = ["a", "c"];
    },
  });
  assert.equal((await joinedBusy.run).outcome, "ended");
  assert.deepEqual(joinedBusy.w.asked, [["sleep"], ["sleep", "htop"]]);
  assert.deepEqual(joinedBusy.ended, [["a", "c"]]);

  const left = world({
    names: ["a", "b"],
    busy: { a: ["sleep"] },
    answers: [true],
    onAsk: (w) => {
      w.names = ["a"];
    },
  });
  assert.equal((await left.run).outcome, "ended");
  assert.deepEqual(left.ended, [["a"]], "b moved to another tab: not this close's to end");
});

test("a pane that moves while the check runs is not ended with the stale list", async () => {
  const t = world({
    names: ["a", "b"],
    onCheck: (w, n) => {
      if (n === 1) w.names = ["a"];
    },
  });
  assert.equal((await t.run).outcome, "ended");
  assert.deepEqual(t.w.checks, [["a", "b"], ["a"]], "the new set is checked");
  assert.deepEqual(t.ended, [["a"]], "b moved to another tab during the check: not ended");
  const gone = world({
    names: ["a"],
    onCheck: (w) => {
      w.names = null;
    },
  });
  assert.deepEqual(await gone.run, { outcome: "gone" });
  assert.deepEqual(gone.ended, []);
});

test("a tab that went away while it asks ends nothing", async () => {
  const t = world({
    names: ["a"],
    busy: { a: ["sleep"] },
    answers: [true],
    onAsk: (w) => {
      w.names = null;
    },
  });
  assert.deepEqual(await t.run, { outcome: "gone" });
  assert.deepEqual(t.ended, []);
});

test("when the check fails it asks with nothing named, and a yes then covers everything", async () => {
  const t = world({ names: ["a"], failing: true, answers: [true] });
  assert.equal((await t.run).outcome, "ended");
  assert.deepEqual(t.w.asked, [null]);
  assert.deepEqual(t.ended, [["a"]]);
});
