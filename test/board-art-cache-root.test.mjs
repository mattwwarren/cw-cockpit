import assert from "node:assert/strict";
import { chmodSync, mkdirSync, truncateSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { openBoardArtParent, openCacheParent, readBounded, validDataPath } from "../board-art-cache-fs.mjs";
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
  const fallback = boardArtRoot("https://example.test", { HOME: base });
  for (const override of ["", "relative"]) {
    assert.deepEqual(boardArtRoot("https://example.test", { HOME: base, XDG_CACHE_HOME: override }), fallback);
  }
  assert.ok(fallback?.path.startsWith(join(base, process.platform === "darwin" ? "Library/Caches" : ".cache")));
  assert.throws(() => boardArtRoot("https://example.test", { HOME: "relative", XDG_CACHE_HOME: "" }), {
    reason: "invalid-input",
  });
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

test("cold lookup rejects a mode violation in its dedicated cache ancestry", async () => {
  const { root } = dirs.fresh();
  const dedicated = dirname(dirname(root.path));
  mkdirSync(dedicated, { mode: 0o755 });
  await assert.rejects(openBoardArtParent(root), { reason: "storage" });
  chmodSync(dedicated, 0o700);
  assert.deepEqual(await openBoardArtParent(root), { status: "missing" });
  await assert.rejects(
    openCacheParent(root, "", {
      hooks: {
        onBoundary(event) {
          if (event.phase === "parent-absence") chmodSync(dedicated, 0o755);
        },
      },
    }),
    { reason: "storage" },
  );
});

test("an ordinary user-owned home can be traversed below a root-owned system ancestor", async (t) => {
  const home = homedir();
  const { lstat, mkdtemp, rm } = await import("node:fs/promises");
  const uid = process.geteuid?.();
  if (!uid || (await lstat(dirname(home))).uid !== 0 || (await lstat(home)).uid !== uid) {
    t.skip("host does not expose a user-owned home directly below a root-owned directory");
    return;
  }
  const base = await mkdtemp(join(home, ".cw-board-cache-test-"));
  try {
    const root = boardArtRoot("https://example.test", { XDG_CACHE_HOME: base });
    assert.deepEqual(await openBoardArtParent(root), { status: "missing" });
    mkdirSync(root.path, { recursive: true, mode: 0o700 });
    const parent = await openBoardArtParent(root);
    assert.ok(!("status" in parent));
    await parent.close();
  } finally {
    await rm(base, { recursive: true });
  }
});

test("growth between path stat and descriptor open rejects before reading", async () => {
  const { root } = dirs.fresh();
  mkdirSync(root.path, { recursive: true, mode: 0o700 });
  const path = join(root.path, "growing.bin");
  writeFileSync(path, Buffer.from("x"), { mode: 0o600 });
  const parent = await openCacheParent(root, "", {
    hooks: {
      onBoundary(event) {
        if (event.phase === "bounded-read" && event.boundary === "before-open") truncateSync(path, 4096);
      },
    },
  });
  assert.ok(!("status" in parent));
  try {
    await assert.rejects(readBounded(parent, "growing.bin", 1), { reason: "storage" });
  } finally {
    await parent.close();
  }
});
