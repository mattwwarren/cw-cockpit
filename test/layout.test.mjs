import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanSpec, leavesOf, serializeNode, specLeaves } from "../public/lib/layout.js";

const leaf = (key) => ({ type: "leaf", pane: { key, kind: "tmux", sid: key, label: key } });
const split = (a, b) => ({ type: "split", dir: "row", ratio: 0.5, a, b });

test("leavesOf walks splits left to right", () => {
  assert.deepEqual(
    leavesOf(split(leaf("a"), split(leaf("b"), leaf("c")))).map((p) => p.key),
    ["a", "b", "c"],
  );
});

test("serializeNode writes the short-key spec the layout is stored in", () => {
  assert.deepEqual(serializeNode(split(leaf("a"), leaf("b"))), {
    t: "s",
    d: "row",
    r: 0.5,
    a: { t: "p", k: "tmux", id: "a", label: "a" },
    b: { t: "p", k: "tmux", id: "b", label: "b" },
  });
});

test("serializeNode → cleanSpec round-trips", () => {
  const spec = serializeNode(split(leaf("a"), leaf("b")));
  assert.deepEqual(cleanSpec(JSON.parse(JSON.stringify(spec))), spec);
});

test("cleanSpec rejects garbage and over-deep trees", () => {
  assert.equal(cleanSpec(null), null);
  assert.equal(cleanSpec({ t: "x" }), null);
  assert.equal(cleanSpec({ t: "p", k: "vim", id: "a" }), null);
  assert.equal(cleanSpec({ t: "s", d: "diagonal", r: 0.5, a: {}, b: {} }), null);
  /** @type {object} */
  let deep = { t: "p", k: "tmux", id: "a" };
  for (let i = 0; i < 64; i++) deep = { t: "s", d: "row", r: 0.5, a: deep, b: { t: "p", k: "tmux", id: "b" } };
  assert.equal(cleanSpec(deep), null);
});

test("cleanSpec fills a missing label from the id and drops a half-valid split", () => {
  assert.deepEqual(cleanSpec({ t: "p", k: "claude", id: "abc12345" }), {
    t: "p",
    k: "claude",
    id: "abc12345",
    label: "abc12345",
  });
  assert.equal(cleanSpec({ t: "s", d: "col", r: 0.5, a: { t: "p", k: "tmux", id: "a" }, b: { t: "x" } }), null);
});

test("specLeaves lists leaf specs in order", () => {
  const spec = serializeNode(split(leaf("a"), split(leaf("b"), leaf("c"))));
  assert.deepEqual(
    specLeaves(spec).map((l) => l.id),
    ["a", "b", "c"],
  );
});
