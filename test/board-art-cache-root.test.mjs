import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { openBoardArtParent, openCacheParent, readBounded, validDataPath } from "../board-art-cache-fs.mjs";
import { readIntent } from "../board-art-cache-intent.mjs";
import { replaceBoardArtFile } from "../board-art-cache-replace.mjs";
import { boardArtRoot } from "../board-art-cache-root.mjs";
import { withBoardArtTransaction } from "../board-art-cache-transaction.mjs";
import {
  crashAtBoundary,
  deferred,
  spawnBoundaryWorker,
  substituteDirectory,
  useBoardCacheDirs,
} from "./board-cache-helpers.mjs";

const dirs = useBoardCacheDirs();

test("the releasing process returns its callback value when the claim moves during confirmation", async () => {
  const { root } = dirs.fresh();
  const worker = spawnBoundaryWorker(root.path, { phase: "claim-release", boundary: "post-sync-read", occurrence: 1 });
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
    await withBoardArtTransaction(root, () => {
      assert.ok(abandoned.every((name) => existsSync(join(claims, name))));
    });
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
          if (event.phase !== "claim-stage-retirement" || event.boundary !== "after-parent-sync") return;
          assert.equal(event.target, claims);
          synced = true;
        },
      },
    },
  );
});

for (const boundary of ["before-remove", "before-owner-retirement"]) {
  test(`dead-stage cleanup preserves a foreign directory at ${boundary}`, async () => {
    const { root } = dirs.fresh();
    await crashAtBoundary(root.path, { phase: "successor-publication", boundary: "before-install", occurrence: 1 });
    let path, foreign, source, original;
    const saved = join(root.path, "saved-marker");
    const recover = (testHooks) =>
      withBoardArtTransaction(root, () => assert.fail("foreign stage admitted"), { testHooks });
    await assert.rejects(
      recover({
        onBoundary(event) {
          if (event.phase !== "claim-stage-retirement" || event.boundary !== boundary) return;
          if (boundary === "before-remove") {
            if (!event.target.includes("/.cw-ref/.cw-ref-")) return;
            path = event.target;
            foreign = substituteDirectory(path, saved);
          } else {
            const { dev, ino } = event.identity;
            source = event.target;
            original = BigInt(ino);
            path = `${source.replace("/.cw-owner-", "/.cw-retired-")}.${dev}.${ino}`;
            mkdirSync(path, { mode: 0o700 });
            foreign = statSync(path, { bigint: true }).ino;
          }
        },
      }),
      { reason: "storage" },
    );
    assert.equal(statSync(path, { bigint: true }).ino, foreign);
    if (boundary === "before-remove") {
      assert.ok(existsSync(saved));
      await assert.rejects(recover(), { reason: "storage" });
      assert.equal(statSync(path, { bigint: true }).ino, foreign);
    } else {
      assert.equal(statSync(source, { bigint: true }).ino, original);
      assert.ok(readdirSync(dirname(source)).some((name) => name.startsWith(".cw-stage-")));
    }
  });
}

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

for (const boundary of ["before", "after"]) {
  test(`a real writer crash ${boundary} rename preserves the correct target`, async () => {
    const { root } = dirs.fresh();
    await withBoardArtTransaction(root, () => undefined);
    const target = join(root.path, "asset.bin");
    const old = Buffer.from("original bytes");
    const next = Buffer.from("replacement bytes");
    writeFileSync(target, old, { mode: 0o600 });
    const oldInode = statSync(target, { bigint: true }).ino;
    const worker = spawnBoundaryWorker(root.path, {
      phase: "target-rename",
      boundary,
      occurrence: 1,
      action: { type: "replace", target: "asset.bin", bytesBase64: next.toString("base64") },
    });
    let newInode;
    try {
      const { event } = await worker.ready;
      newInode = BigInt(event.identity.ino);
      assert.notEqual(newInode, oldInode);
      assert.equal(statSync(target, { bigint: true }).ino, boundary === "before" ? oldInode : newInode);
    } finally {
      await worker.reap("SIGKILL");
    }
    assert.throws(() => process.kill(worker.child.pid, 0), { code: "ESRCH" });
    let synced = false;
    const testHooks = {
      onBoundary(event) {
        if (event.phase === "evidence-absence" && event.boundary === "after-parent-sync") synced = true;
      },
    };
    const assertRecovered = () => {
      assert.equal(synced, true);
      assert.equal(statSync(target, { bigint: true }).ino, boundary === "before" ? oldInode : newInode);
      assert.deepEqual(readFileSync(target), boundary === "before" ? old : next);
      const coordination = /^(?:replacement-|\.cw-replacement-cleanup\.|\.cw-scratch-)/;
      assert.ok(readdirSync(root.path).every((name) => !coordination.test(name)));
    };
    await withBoardArtTransaction(root, assertRecovered, { testHooks });
  });
}

test("a fulfilled callback drains a held replacement and reports an unawaited overlap", async () => {
  const { root } = dirs.fresh();
  const held = deferred();
  const admitted = deferred();
  const resume = deferred();
  let released = false;
  let returned = false;
  let replacement;
  const running = withBoardArtTransaction(
    root,
    async (tx) => {
      replacement = replaceBoardArtFile(tx, "first.bin", Buffer.from("first"));
      await held.promise;
      try {
        void replaceBoardArtFile(tx, "second.bin", Buffer.from("second"));
        returned = true;
      } finally {
        admitted.resolve();
      }
    },
    {
      testHooks: {
        async onBoundary(event) {
          if (event.phase === "intent" && event.boundary === "after") {
            held.resolve();
            await resume.promise;
          }
        },
        beforeRelease() {
          released = true;
        },
      },
    },
  );
  const rejected = assert.rejects(running, { reason: "invalid-input" });
  try {
    await Promise.race([admitted.promise, running]);
    assert.equal(released, false);
  } finally {
    resume.resolve();
  }
  await rejected;
  assert.equal(returned, true);
  assert.deepEqual(await replacement, { status: "committed", peakBytes: 5 });
  assert.equal(released, true);
  assert.equal(existsSync(join(root.path, "second.bin")), false);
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
