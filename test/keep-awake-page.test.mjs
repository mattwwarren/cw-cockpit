// The page side of keep-awake (public/features/keep-awake.js): what it tells the desktop shell and when.
// The shell is a stub bridge on `window`; the agent list is the page's own shared state.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { state } from "../public/core/state.js";
import { applyKeepAwake, syncKeepAwake } from "../public/features/keep-awake.js";

/** @type {boolean[]} */
let sent = [];
const working = { id: "a1", state: "working" };
const done = { id: "a1", state: "done" };

beforeEach(() => {
  sent = [];
  Reflect.set(globalThis, "window", {
    CockpitDesktop: { setKeepAwake: (/** @type {boolean} */ hold) => sent.push(hold) },
  });
  state.agents = [];
  state.agentsOk = true;
  applyKeepAwake("off"); // module state carries over between tests: start each from off, nothing held
  sent = [];
});

test("while-working holds when an agent is working, re-asserts on each poll, and lets go once", () => {
  state.agents = [working];
  applyKeepAwake("while-working");
  assert.deepEqual(sent, [true]);
  syncKeepAwake();
  syncKeepAwake();
  assert.deepEqual(sent, [true, true, true], "a hold is re-sent, so a hold main lost is asserted again");
  state.agents = [done];
  syncKeepAwake();
  syncKeepAwake();
  assert.deepEqual(sent, [true, true, true, false], "the release is sent once, then nothing");
});

test("a mode change applies at once; off after on releases", () => {
  state.agents = [];
  applyKeepAwake("always");
  assert.deepEqual(sent, [true]);
  applyKeepAwake("off");
  assert.deepEqual(sent, [true, false]);
});

test("an unusable mode is off: nothing is held and nothing is sent", () => {
  state.agents = [working];
  applyKeepAwake("sometimes");
  applyKeepAwake(undefined);
  syncKeepAwake();
  assert.deepEqual(sent, []);
});

test("a failed agents poll holds nothing under while-working", () => {
  state.agents = [working];
  state.agentsOk = false;
  applyKeepAwake("while-working");
  assert.deepEqual(sent, []);
});

test("without the desktop bridge (the browser) nothing throws", () => {
  Reflect.set(globalThis, "window", {});
  state.agents = [working];
  assert.doesNotThrow(() => applyKeepAwake("always"));
  assert.doesNotThrow(() => syncKeepAwake());
});
