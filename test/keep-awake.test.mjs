// The keep-awake rule (public/lib/keep-awake.js) and the schema's options for it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { DEFAULT_KEEP_AWAKE, isKeepAwake, KEEP_AWAKE_MODES, shouldHoldAwake } from "../public/lib/keep-awake.js";

const working = { state: "working" };
const done = { state: "done" };
const busy = { state: "busy" }; // an interactive session reported busy: working too
const live = (/** @type {object[]} */ agents, agentsOk = true) => ({ agents, agentsOk });

test("off never holds; always always holds, even before any poll answered", () => {
  assert.equal(shouldHoldAwake("off", live([working])), false);
  assert.equal(shouldHoldAwake("always", live([], false)), true);
});

test("while-working holds exactly while an agent is working or busy", () => {
  assert.equal(shouldHoldAwake("while-working", live([])), false);
  assert.equal(shouldHoldAwake("while-working", live([done])), false);
  assert.equal(shouldHoldAwake("while-working", live([done, working])), true);
  assert.equal(shouldHoldAwake("while-working", live([busy])), true);
});

test("while-working does not hold on a poll that failed; an unknown mode is off", () => {
  assert.equal(shouldHoldAwake("while-working", live([working], false)), false);
  assert.equal(shouldHoldAwake("sometimes", live([working])), false);
  assert.equal(shouldHoldAwake(undefined, live([working])), false);
});

test("the schema offers exactly these modes, with off as the default", async () => {
  const schema = JSON.parse(await readFile(new URL("../config.schema.json", import.meta.url), "utf8"));
  const field = schema.properties.power.properties.keepAwake;
  assert.deepEqual(field.enum, [...KEEP_AWAKE_MODES]);
  assert.equal(field.default, DEFAULT_KEEP_AWAKE);
  assert.equal(isKeepAwake("while-working"), true);
  assert.equal(isKeepAwake("on"), false);
});
