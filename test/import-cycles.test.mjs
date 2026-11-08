import assert from "node:assert/strict";
import { test } from "node:test";
import { cycleProblems, cycleRatchet, cycles, featureGraph } from "../scripts/lib/import-cycles.mjs";

const F = "public/features/";
/** @param {Record<string, string[]>} edges file name -> the file names it imports */
const filesFor = (edges) =>
  Object.entries(edges).map(([name, targets]) => ({
    path: `${F}${name}`,
    text: targets.map((t) => `import { x } from "./${t}";`).join("\n"),
  }));
const found = (/** @type {Record<string, string[]>} */ edges) => cycles(featureGraph(filesFor(edges)));

test("a chain has no cycle", () => assert.deepEqual(found({ "a.js": ["b.js"], "b.js": ["c.js"], "c.js": [] }), []));

test("a two-module and a three-module cycle are found, largest first", () => {
  const result = found({
    "a.js": ["b.js"],
    "b.js": ["a.js"],
    "x.js": ["y.js"],
    "y.js": ["z.js"],
    "z.js": ["x.js", "a.js"],
  });
  assert.deepEqual(
    result.map((c) => c.map((p) => p.replace(F, ""))),
    [
      ["x.js", "y.js", "z.js"],
      ["a.js", "b.js"],
    ],
  );
  assert.deepEqual(cycleRatchet(result), { "cycle-1": 3, "cycle-2": 2 });
});

test("a module importing itself is a cycle; imports outside features, bare and computed ones are not edges", () => {
  const files = [
    { path: `${F}a.js`, text: 'import { a } from "./a.js";' },
    { path: `${F}b.js`, text: 'import { s } from "../core/state.js";\nimport ws from "ws";\nimport(x);' },
  ];
  assert.deepEqual(cycles(featureGraph(files)), [[`${F}a.js`]]);
});

test("a subfolder of features takes part", () => {
  const files = [
    { path: `${F}a.js`, text: 'import { x } from "./sub/b.js";' },
    { path: `${F}sub/b.js`, text: 'import { x } from "../a.js";' },
  ];
  assert.equal(cycles(featureGraph(files)).length, 1);
});

test("the ratchet fails a new cycle and a grown cycle, and demands the record shrinks with the code", () => {
  assert.deepEqual(cycleProblems({ "cycle-1": 10 }, { "cycle-1": 10 }), []);
  assert.match(
    cycleProblems({ "cycle-1": 10, "cycle-2": 2 }, { "cycle-1": 10 })[0] ?? "",
    /cycle-2: a new import cycle/,
  );
  assert.match(cycleProblems({ "cycle-1": 11 }, { "cycle-1": 10 })[0] ?? "", /grew from 10 to 11/);
  assert.match(cycleProblems({ "cycle-1": 9 }, { "cycle-1": 10 })[0] ?? "", /shrank from 10 to 9/);
  assert.match(cycleProblems({}, { "cycle-1": 10 })[0] ?? "", /no such cycle any more/);
});
