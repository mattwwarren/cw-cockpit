import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampSplitRatio,
  cleanSpec,
  dropZone,
  edgeSplit,
  leavesOf,
  paneKey,
  pruneBoardSpecs,
  serializeNode,
  specLeaves,
  swapLeaves,
  unlinkLeaf,
} from "../public/lib/layout.js";

test("saved board pruning keeps the first valid leaf and collapses invalid branches", () => {
  const board = (id) => ({ t: "p", k: "board", id, label: "Squad board" });
  const terminal = { t: "p", k: "tmux", id: "shell", label: "shell" };
  const parsed = [
    { spec: cleanSpec({ t: "s", d: "row", r: 0.5, a: board(null), b: terminal }), focus: "shell" },
    { spec: cleanSpec(board("main")), focus: "board:main" },
    { spec: cleanSpec({ t: "s", d: "row", r: 0.5, a: board("main"), b: terminal }), focus: "shell" },
  ];
  assert.deepEqual(parsed[0].spec.a, { t: "p", k: "board", id: null, label: "Squad board" });
  const pruned = pruneBoardSpecs(parsed);
  assert.deepEqual(
    pruned.map((tab) => tab.spec),
    [terminal, board("main"), terminal],
  );
  assert.deepEqual(
    pruned.map((tab) => tab.focus),
    ["shell", "board:main", "shell"],
  );
});

test("cleanSpec preserves malformed board leaves until board-specific pruning", () => {
  for (const id of [undefined, "", 7, null, "other"]) {
    const raw = { t: "s", d: "row", r: 0.5, a: { t: "p", k: "board", id }, b: { t: "p", k: "tmux", id: "ok" } };
    const clean = cleanSpec(raw);
    assert.ok(clean, `split retained for ${String(id)}`);
    assert.deepEqual(pruneBoardSpecs([{ spec: clean }])[0].spec, { t: "p", k: "tmux", id: "ok", label: "ok" });
  }
});

test("clampSplitRatio preserves interiors and clamps creation and restore ratios", () => {
  assert.equal(clampSplitRatio(0.42), 0.42);
  assert.equal(clampSplitRatio(-1), 0.05);
  assert.equal(clampSplitRatio(2), 0.95);
});

test("clampSplitRatio uses measured minimum pane bounds and safe fallbacks", () => {
  assert.equal(clampSplitRatio(0, 400), 0.3);
  assert.equal(clampSplitRatio(1, 400), 0.7);
  assert.equal(clampSplitRatio(0.43, 400), 0.43);
  assert.equal(clampSplitRatio(0.1, 240), 0.5);
  assert.equal(clampSplitRatio(0.1, 239), 0.5);
  assert.equal(clampSplitRatio(Number.NaN, 400), 0.5);
  assert.equal(clampSplitRatio(0.2, Number.POSITIVE_INFINITY), 0.5);
});

const leaf = (key) => ({ type: "leaf", pane: { key, kind: "tmux", sid: key, label: key } });
const split = (a, b) => ({ type: "split", dir: "row", ratio: 0.5, a, b });
// The runtime shape: every node carries its parent pointer.
const pleaf = (key) => ({ ...leaf(key), parent: null });
const link = (node, parent = null) => {
  node.parent = parent;
  if (node.type === "split") {
    link(node.a, node);
    link(node.b, node);
  }
  return node;
};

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

const rect = { left: 100, top: 50, width: 400, height: 200 };
const at = (fx, fy) => dropZone(rect, rect.left + fx * rect.width, rect.top + fy * rect.height);

test("dropZone: the middle of a rect is the centre", () => {
  assert.equal(at(0.5, 0.5), "center");
  assert.equal(at(0.3, 0.7), "center");
});

test("dropZone: each edge band returns its edge", () => {
  assert.equal(at(0.1, 0.5), "left");
  assert.equal(at(0.9, 0.5), "right");
  assert.equal(at(0.5, 0.1), "top");
  assert.equal(at(0.5, 0.9), "bottom");
});

test("dropZone: a corner goes to the nearer edge", () => {
  assert.equal(at(0.1, 0.2), "left");
  assert.equal(at(0.2, 0.1), "top");
  assert.equal(at(0.9, 0.8), "right");
  assert.equal(at(0.8, 0.9), "bottom");
});

test("dropZone: a point exactly on the 0.25 band boundary is an edge", () => {
  assert.equal(at(0.25, 0.5), "left");
  assert.equal(at(0.5, 0.75), "bottom");
  assert.equal(at(0.26, 0.5), "center");
});

test("edgeSplit maps the four edges and rejects anything else", () => {
  assert.deepEqual(edgeSplit("left"), { direction: "row", before: true });
  assert.deepEqual(edgeSplit("right"), { direction: "row", before: false });
  assert.deepEqual(edgeSplit("top"), { direction: "col", before: true });
  assert.deepEqual(edgeSplit("bottom"), { direction: "col", before: false });
  assert.equal(edgeSplit("center"), null);
  assert.equal(edgeSplit("diagonal"), null);
  assert.equal(edgeSplit(undefined), null);
});

test("unlinkLeaf: a nested leaf is replaced by its sibling under the grandparent", () => {
  const a = pleaf("a");
  const b = pleaf("b");
  const c = pleaf("c");
  const inner = split(b, c);
  const root = link(split(a, inner));
  const result = unlinkLeaf(b);
  assert.ok(result);
  assert.equal(result.sibling, c);
  assert.equal(result.parent, inner);
  assert.equal(result.grand, root);
  assert.equal(root.b, c);
  assert.equal(c.parent, root);
  assert.equal(b.parent, null);
  assert.deepEqual(
    leavesOf(root).map((p) => p.key),
    ["a", "c"],
  );
});

test("unlinkLeaf: at the top the sibling becomes the root", () => {
  const a = pleaf("a");
  const b = pleaf("b");
  link(split(a, b));
  const result = unlinkLeaf(a);
  assert.ok(result);
  assert.equal(result.sibling, b);
  assert.equal(result.grand, null);
  assert.equal(b.parent, null);
  assert.equal(a.parent, null);
});

test("unlinkLeaf: a parentless leaf is refused and nothing changes", () => {
  const a = pleaf("a");
  assert.equal(unlinkLeaf(a), null);
  assert.equal(a.parent, null);
});

test("swapLeaves: siblings trade places", () => {
  const a = pleaf("a");
  const b = pleaf("b");
  const root = link(split(a, b));
  swapLeaves(a, b);
  assert.equal(root.a, b);
  assert.equal(root.b, a);
  assert.equal(a.parent, root);
  assert.equal(b.parent, root);
});

test("swapLeaves: leaves under different parents trade slots and parents", () => {
  const a = pleaf("a");
  const b = pleaf("b");
  const c = pleaf("c");
  const inner = split(b, c);
  const root = link(split(a, inner));
  swapLeaves(a, c);
  assert.equal(root.a, c);
  assert.equal(inner.b, a);
  assert.equal(c.parent, root);
  assert.equal(a.parent, inner);
  assert.deepEqual(
    leavesOf(root).map((p) => p.key),
    ["c", "b", "a"],
  );
});

test("swapLeaves: the same leaf is a no-op", () => {
  const a = pleaf("a");
  const root = link(split(a, pleaf("b")));
  swapLeaves(a, a);
  assert.equal(root.a, a);
});

test("paneKey keeps its two existing outputs and namespaces every other kind", () => {
  assert.equal(paneKey("tmux", "cockpit-x"), "tmux:cockpit-x");
  assert.equal(paneKey("claude", "abcd1234"), "abcd1234");
  assert.equal(paneKey("preview", "/ws/a.md"), "preview:/ws/a.md");
});

test("cleanSpec accepts the preview kind and still rejects unknown kinds", () => {
  assert.deepEqual(cleanSpec({ t: "p", k: "preview", id: "/ws/a.md", label: "a.md" }), {
    t: "p",
    k: "preview",
    id: "/ws/a.md",
    label: "a.md",
  });
  assert.equal(cleanSpec({ t: "p", k: "vim", id: "/ws/a.md" }), null);
});

test("a serialized preview leaf round-trips", () => {
  const node = { type: "leaf", pane: { key: "preview:/ws/a.md", kind: "preview", sid: "/ws/a.md", label: "a.md" } };
  assert.deepEqual(cleanSpec(serializeNode(node)), { t: "p", k: "preview", id: "/ws/a.md", label: "a.md" });
});
