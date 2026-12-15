import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  openBoardArtParent,
  openCacheParent,
  readBounded,
  removeDurably,
  validDataPath,
} from "../board-art-cache-fs.mjs";
import { readIntent } from "../board-art-cache-intent.mjs";
import { replaceBoardArtFile } from "../board-art-cache-replace.mjs";
import { boardArtRoot } from "../board-art-cache-root.mjs";
import { withBoardArtTransaction } from "../board-art-cache-transaction.mjs";
import { spawnBoundaryWorker, useBoardCacheDirs } from "./board-cache-helpers.mjs";

const dirs = useBoardCacheDirs();

test("the releasing process returns its callback value after a successor compacts its claim", async () => {
  const { root } = dirs.fresh();
  const worker = spawnBoundaryWorker(root.path, { phase: "claim-release", boundary: "before-sync", occurrence: 1 });
  try {
    const { event } = await worker.ready;
    assert.ok(existsSync(join(event.target, ".cw-released")));
    assert.equal(await withBoardArtTransaction(root, () => "successor"), "successor");
    assert.equal(existsSync(event.target), false);
    await withBoardArtTransaction(root, () => undefined);
    worker.continue();
    assert.equal((await worker.finished).value, "boundary-complete");
  } finally {
    await worker.reap();
  }
  await withBoardArtTransaction(root, () => undefined);
  assert.ok(readdirSync(join(root.path, ".cw-claims")).every((name) => !name.startsWith(".cw-retired-")));
});

test("a dead contender's unpublished stage is durably reclaimed", async () => {
  const { root } = dirs.fresh();
  await withBoardArtTransaction(root, () => undefined);
  const worker = spawnBoundaryWorker(root.path, {
    phase: "successor-publication",
    boundary: "before-install",
    occurrence: 1,
  });
  const claims = join(root.path, ".cw-claims");
  let abandoned;
  try {
    await worker.ready;
    abandoned = readdirSync(claims).filter(
      (name) => name.includes("stage") || name.startsWith(`.cw-owner-${worker.child.pid}.`),
    );
    assert.ok(abandoned.length >= 2);
    assert.equal(
      await withBoardArtTransaction(root, () => {
        assert.ok(abandoned.every((name) => existsSync(join(claims, name))));
        return "live contender preserved";
      }),
      "live contender preserved",
    );
  } finally {
    await worker.reap();
  }
  assert.throws(() => process.kill(worker.child.pid, 0), { code: "ESRCH" });
  let synced = false;
  await withBoardArtTransaction(
    root,
    () => {
      assert.equal(synced, true);
      assert.ok(abandoned.every((name) => !existsSync(join(claims, name))));
    },
    {
      testHooks: {
        onBoundary(event) {
          if (event.phase === "claim-stage-retirement" && event.boundary === "after-parent-sync") {
            assert.equal(event.target, claims);
            assert.ok(abandoned.every((name) => !existsSync(join(claims, name))));
            synced = true;
          }
        },
      },
    },
  );
});

test("acquisition retries the containing-directory sync for a visible cache component", async () => {
  const { root, cache } = dirs.fresh();
  const syncs = [];
  let failSync = true;
  const testHooks = {
    onBoundary(event) {
      if (event.phase !== "parent-creation" || event.target !== cache) return;
      syncs.push(event.identity);
      if (failSync) throw new Error("interrupted cache directory creation");
    },
  };
  await assert.rejects(
    withBoardArtTransaction(root, () => assert.fail("sync failed"), { testHooks }),
    {
      reason: "storage",
    },
  );
  assert.ok(existsSync(join(cache, "cw-cockpit")));
  failSync = false;
  await withBoardArtTransaction(
    root,
    () => {
      assert.equal(syncs.length, 2);
      assert.deepEqual(syncs[0], syncs[1]);
    },
    { testHooks },
  );
});

test("recovery rejects an intent that tries to substitute the applied target inode", async () => {
  const { root } = dirs.fresh();
  const bytes = Buffer.from("same bytes as replacement");
  const worker = spawnBoundaryWorker(root.path, {
    phase: "target-rename",
    boundary: "after",
    occurrence: 1,
    action: { type: "replace", target: "asset.bin", bytesBase64: bytes.toString("base64") },
  });
  try {
    await worker.ready;
  } finally {
    await worker.reap();
  }
  const unit = join(root.path, "replacement-active");
  const target = join(root.path, "asset.bin");
  const original = join(root.path, "original.bin");
  renameSync(target, original);
  writeFileSync(target, bytes, { mode: 0o600 });
  const { dev, ino } = statSync(target, { bigint: true });
  assert.notEqual(ino, statSync(original, { bigint: true }).ino);
  const intent = await readIntent(unit);
  intent.next.identity = { dev: dev.toString(), ino: ino.toString() };
  const encoded = Buffer.from(JSON.stringify(intent)).toString("base64url");
  for (const entry of readdirSync(unit).filter((name) => name.startsWith(".cw-intent-"))) rmdirSync(join(unit, entry));
  for (const [index, chunk] of encoded.match(/.{1,150}/g).entries()) {
    mkdirSync(join(unit, `.cw-intent-${String(index).padStart(3, "0")}-${chunk}`), { mode: 0o700 });
  }
  const entries = readdirSync(unit).sort();
  await assert.rejects(
    withBoardArtTransaction(root, () => assert.fail("ambiguous replacement")),
    { reason: "storage" },
  );
  assert.deepEqual(readdirSync(unit).sort(), entries);
  assert.equal(statSync(target, { bigint: true }).ino, ino);
});

test("replacement and removal exclude overlapping caller mutations", async () => {
  const { root } = dirs.fresh();
  await assert.rejects(
    withBoardArtTransaction(root, async (tx) => {
      writeFileSync(join(root.path, "owned.bin"), "owned", { mode: 0o600 });
      const parent = await openBoardArtParent(tx);
      assert.ok(!("status" in parent));
      const file = await readBounded(parent, "owned.bin", 5);
      assert.equal(file.status, "present");
      const evidence = { parentIdentity: parent.identity, identity: file.identity };
      const replacement = replaceBoardArtFile(tx, "other.bin", Buffer.from("new"));
      await assert.rejects(removeDurably(parent, "owned.bin", evidence), { reason: "invalid-input" });
      await replacement;
      const removal = removeDurably(parent, "owned.bin", evidence);
      assert.throws(() => replaceBoardArtFile(tx, "other.bin", Buffer.from("new")), { reason: "invalid-input" });
      await removal;
    }),
    { reason: "invalid-input" },
  );
  assert.equal(existsSync(join(root.path, "owned.bin")), false);
  assert.equal(existsSync(join(root.path, "other.bin")), true);
});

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
