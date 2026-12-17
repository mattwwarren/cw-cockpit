import assert from "node:assert/strict";
import { test } from "node:test";
import {
  collapseForm,
  FORMS,
  gaitProfileOf,
  idleIdentityBytes,
  idleOffset,
  PROFILES,
} from "../public/lib/board/idle.js";

test("four-form collapse and source identity bytes", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(collapseForm), [0, 0, 1, 2, 2, 3]);
  assert.equal(new TextDecoder().decode(idleIdentityBytes("é", "😀")), "1:é1:😀");
});

test("all ten recorded gait profiles are deterministic and null metadata is still", () => {
  const keys = [
    "quadruped",
    "biped",
    "serpentine",
    "avian",
    "aquatic",
    "insectoid",
    "compact_dragon",
    "grub",
    "hatchling",
    "fry",
  ];
  assert.deepEqual(Object.keys(PROFILES), keys);
  assert.deepEqual(FORMS, ["rookie", "champion", "ultimate", "mega"]);
  for (const key of keys) assert.ok(gaitProfileOf(key));
  assert.equal(gaitProfileOf("constructor"), null);
  assert.equal(gaitProfileOf("__proto__"), null);
  assert.equal(gaitProfileOf("unknown"), null);
  const zero = new Uint8Array(32);
  assert.deepEqual(idleOffset(null, null, 0.45), { x: 0, y: 0 });
  assert.throws(() => idleOffset("upright stride", zero, 0), /unknown idle gait key/);
  for (const key of ["constructor", "toString", "__proto__"]) {
    assert.throws(() => idleOffset(key, zero, 0), { message: `unknown idle gait key: ${key}` });
  }
  assert.deepEqual(
    ["quadruped", "quadruped", "biped", "serpentine", "serpentine", "aquatic"].map((key) =>
      idleOffset(key, zero, 0.45),
    ),
    [
      { x: 0, y: 1 },
      { x: 0, y: 1 },
      { x: 1, y: 0 },
      { x: 2, y: 1 },
      { x: 2, y: 1 },
      { x: 1, y: -1 },
    ],
  );
});
