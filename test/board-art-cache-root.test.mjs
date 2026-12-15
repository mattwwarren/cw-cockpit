import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { openBoardArtParent, readBounded, validDataPath } from "../board-art-cache-fs.mjs";
import { boardArtRoot } from "../board-art-cache-root.mjs";
import { useBoardCacheDirs } from "./board-cache-helpers.mjs";

const dirs = useBoardCacheDirs();

test("root calculation canonicalizes origins and does not create storage", () => {
  const { base, cache } = dirs.fresh();
  const one = boardArtRoot("https://EXAMPLE.test/", { HOME: base, XDG_CACHE_HOME: cache });
  const two = boardArtRoot("https://example.test", { HOME: base, XDG_CACHE_HOME: cache });
  assert.deepEqual(one, two);
  assert.equal(one?.canonicalOrigin, "https://example.test");
  assert.equal(one?.path.startsWith(cache), true);
  assert.equal(boardArtRoot("", { HOME: base }), null);
  assert.throws(
    () => boardArtRoot("https://example.test", { HOME: base, XDG_CACHE_HOME: "" }),
    (/** @type {any} */ error) => error.reason === "invalid-input",
  );
});

test("standalone open distinguishes a proven cold root from an inaccessible parent", async () => {
  const { root } = dirs.fresh();
  const missing = await openBoardArtParent(root);
  assert.deepEqual(missing, { status: "missing" });
  mkdirSync(root.path, { recursive: true, mode: 0o700 });
  const parent = await openBoardArtParent(root);
  if ("status" in parent) throw new Error("expected existing parent");
  writeFileSync(join(root.path, "empty"), Buffer.alloc(0), { mode: 0o600 });
  const empty = await readBounded(parent, "empty", 0);
  assert.equal(empty.status, "present");
  assert.deepEqual(empty.bytes, Buffer.alloc(0));
  assert.equal(typeof empty.identity.dev, "string");
  await parent.close();
});

test("shared cache component grammar rejects coordination and noncanonical names", () => {
  for (const value of [
    "/absolute",
    "../up",
    "a//b",
    "a/",
    "A",
    "x\\y",
    "replacement-active",
    "replacement-any",
    ".cw-marker",
    "trailing.",
    "trailing\n",
  ])
    assert.equal(validDataPath(value), false, value);
  assert.equal(validDataPath("manifest.json"), true);
  assert.equal(validDataPath("a/b.json"), true);
  assert.equal(validDataPath("", "parent"), true);
});
