import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { openBoardArtParent, readBounded, removeDurably } from "../board-art-cache-fs.mjs";
import { replaceBoardArtFile } from "../board-art-cache-replace.mjs";
import { withBoardArtTransaction } from "../board-art-cache-transaction.mjs";
import {
  assertRetainedRelease,
  crashAtBoundary,
  crashDuringIntentPublication,
  findCacheEntry,
  scopedBoundaryHooks,
  seedCacheFile,
  substituteCleanupProof,
  substituteDirectory,
  useBoardCacheDirs,
} from "./board-cache-helpers.mjs";

const dirs = useBoardCacheDirs();

const restoreBoundaries = {
  "evidence-absence": "after-parent-sync",
  "anchor-publication": "before-rename",
  "anchor-retirement": "after-rename",
  "release-retirement": "before-remove",
};
for (const mode of ["initial", "recover", "substitute", ...Object.keys(restoreBoundaries)]) {
  test(`unpublished intent recovery with mode ${mode}`, async () => {
    const { root } = dirs.fresh();
    const { stage, original, owner } = await crashDuringIntentPublication(root.path, mode === "initial");
    const saved = join(root.path, "saved-unit");
    const unexpected = () => assert.fail("unverified stage admitted");
    if (mode === "substitute") {
      const foreign = substituteDirectory(stage, saved);
      await assert.rejects(withBoardArtTransaction(root, unexpected), { reason: "storage" });
      assert.equal(statSync(stage, { bigint: true }).ino, foreign);
      assert.ok(existsSync(saved));
    } else if (mode in restoreBoundaries) {
      renameSync(stage, saved);
      const boundary = restoreBoundaries[mode];
      const testHooks = scopedBoundaryHooks([{ phase: mode, boundary, occurrence: 1 }], () => renameSync(saved, stage));
      await assert.rejects(withBoardArtTransaction(root, unexpected, { testHooks }), { reason: "storage" });
      assert.equal(statSync(stage, { bigint: true }).ino, original);
      assertRetainedRelease(root.path, owner);
    }
    if (mode !== "substitute") await withBoardArtTransaction(root, () => assert.equal(existsSync(stage), false));
    assert.equal(existsSync(join(root.path, "unpublished.bin")), false);
  });
}

test("replacement atomically installs bytes and reports the coexistence peak", async () => {
  const { root } = dirs.fresh();
  const target = seedCacheFile(root.path, "sprite.png", Buffer.from("old"));
  const result = await withBoardArtTransaction(root, (tx) =>
    replaceBoardArtFile(tx, "sprite.png", Buffer.from("new bytes")),
  );
  assert.deepEqual(result, { status: "committed", peakBytes: 12 });
  assert.equal(readFileSync(target, "utf8"), "new bytes");
});

test("declined replacement leaves the original target untouched", async () => {
  const { root } = dirs.fresh();
  const target = seedCacheFile(root.path, "asset.bin", Buffer.from("old"));
  const result = await withBoardArtTransaction(root, (tx) =>
    replaceBoardArtFile(tx, "asset.bin", Buffer.from("next"), { guard: (peak) => peak !== 7 }),
  );
  assert.deepEqual(result, { status: "declined", peakBytes: 7 });
  assert.equal(readFileSync(target, "utf8"), "old");
});

test("replacement snapshots bytes before suspension and retains them after intent publication", async () => {
  const { root } = dirs.fresh();
  const bytes = Buffer.from("intent snapshot");
  const expected = Buffer.from(bytes);
  const hooks = scopedBoundaryHooks(
    [{ phase: "intent", boundary: "after", target: "intent.bin", occurrence: 1 }],
    () => {
      bytes.fill(0x78);
    },
  );
  const start = (tx) => {
    const pending = replaceBoardArtFile(tx, "intent.bin", bytes);
    bytes.fill(0x79);
    return pending;
  };
  await withBoardArtTransaction(root, start, { testHooks: hooks });
  assert.deepEqual(readFileSync(join(root.path, "intent.bin")), expected);
});

test("recovery authenticates synced scratch against the private snapshot", async () => {
  const { root } = dirs.fresh();
  const bytes = Buffer.from("recovery snapshot");
  const expected = Buffer.from(bytes);
  let mutated = false;
  let interrupted = false;
  await assert.rejects(
    withBoardArtTransaction(root, (tx) => replaceBoardArtFile(tx, "recovery.bin", bytes), {
      testHooks: {
        onBoundary(event) {
          if (event.phase === "intent" && event.boundary === "after") {
            bytes.fill(0x78);
            mutated = true;
          }
          if (event.phase === "write-complete" && event.boundary === "after") {
            interrupted = true;
            throw new Error("stop after synced scratch");
          }
        },
      },
    }),
    (/** @type {any} */ error) => error.reason === "storage",
  );
  assert.equal(mutated, true);
  assert.equal(interrupted, true);
  assert.equal(readdirSync(root.path).includes("replacement-active"), true);
  await withBoardArtTransaction(root, () => undefined);
  assert.equal(readdirSync(root.path).includes("replacement-active"), false);
  assert.equal(readdirSync(root.path).includes("recovery.bin"), false);
  assert.notDeepEqual(bytes, expected);
});

for (const mode of ["partial", "partial-swap", "cleanup-swap", "retiring-swap", "target-swap", "scratch-reappears"]) {
  test(`replacement retirement with ${mode}`, async () => {
    const { root } = dirs.fresh();
    const target = join(root.path, "retired.bin");
    const expected = Buffer.from("new");
    const saved = join(root.path, "saved");
    const boundary = mode.startsWith("partial")
      ? "after-marker-unlink"
      : mode === "cleanup-swap"
        ? "after-rename"
        : "after-retiring-rename";
    let unit, marker, foreign, original, scratch;
    const testHooks = scopedBoundaryHooks(
      [
        { phase: "scratch-binding", boundary: "after", occurrence: 1 },
        { phase: "evidence-retirement", boundary, occurrence: 1 },
      ],
      (event) => {
        if (event.phase === "scratch-binding") {
          scratch = findCacheEntry(root.path, /^\.cw-scratch-/);
          return;
        }
        unit = findCacheEntry(root.path, /^(replacement-retiring|\.cw-replacement-cleanup\.)/);
        if (mode === "partial") throw new Error("stop during marker cleanup");
        if (mode === "scratch-reappears") return void writeFileSync(scratch, "x", { mode: 0o600 });
        marker = mode === "target-swap" ? target : findCacheEntry(unit, /^\.cw-intent-/);
        original = statSync(marker).ino;
        if (mode !== "target-swap") foreign = substituteDirectory(marker, saved);
        else {
          renameSync(target, saved);
          writeFileSync(target, expected, { mode: 0o600 });
          foreign = statSync(target, { bigint: true }).ino;
        }
        if (mode === "cleanup-swap") substituteCleanupProof(marker, join(root.path, "saved-proof"));
      },
    );
    const replace = (tx) => replaceBoardArtFile(tx, "retired.bin", expected);
    await assert.rejects(withBoardArtTransaction(root, replace, { testHooks }), { reason: "storage" });
    assert.ok(existsSync(unit));
    if (mode !== "partial") {
      const retry = withBoardArtTransaction(root, () => assert.fail("changed retirement state admitted"));
      await assert.rejects(retry, { reason: "storage" });
      if (marker) {
        assert.equal(statSync(marker, { bigint: true }).ino, foreign);
        assert.equal(statSync(saved).ino, original);
      } else assert.equal(readFileSync(scratch, "utf8"), "x");
    } else await withBoardArtTransaction(root, () => assert.equal(existsSync(unit), false));
    assert.deepEqual(readFileSync(target), expected);
  });
}

test("a bound partial scratch is reconciled and blocks another mutation in its transaction", async () => {
  const { root } = dirs.fresh();
  const failure = new Error("writer stopped after binding");
  let injected = false;
  await assert.rejects(
    withBoardArtTransaction(
      root,
      async (tx) => {
        await assert.rejects(
          replaceBoardArtFile(tx, "partial.bin", Buffer.from("complete payload")),
          (/** @type {any} */ error) => error.reason === "storage",
        );
        const parent = await tx.openParent();
        const identity = parent.identity;
        await assert.rejects(tx.remove(parent, "other.bin", { parentIdentity: identity, identity }), {
          reason: "invalid-input",
        });
        await assert.rejects(
          replaceBoardArtFile(tx, "other.bin", Buffer.from("must wait")),
          (/** @type {any} */ error) => error.reason === "invalid-input",
        );
      },
      {
        testHooks: {
          onBoundary(event) {
            if (!injected && event.phase === "partial-write" && event.boundary === "before") {
              injected = true;
              throw failure;
            }
          },
        },
      },
    ),
    (/** @type {any} */ error) => error.reason === "storage",
  );
  assert.equal(injected, true);
  await withBoardArtTransaction(root, (tx) => replaceBoardArtFile(tx, "partial.bin", Buffer.from("recovered")));
  assert.equal(readFileSync(join(root.path, "partial.bin"), "utf8"), "recovered");
  assert.equal(existsSync(join(root.path, "replacement-active")), false);
});

test("a caught invalid replacement rejects the transaction in registration order", async () => {
  const { root } = dirs.fresh();
  let first;
  await assert.rejects(
    withBoardArtTransaction(root, async (tx) => {
      const invalid = replaceBoardArtFile(tx, "../escape", Buffer.from("x"));
      void replaceBoardArtFile(tx, "x", /** @type {any} */ ("not bytes"));
      await assert.rejects(invalid, (error) => {
        first = error;
        return Reflect.get(/** @type {object} */ (error), "reason") === "invalid-input";
      });
    }),
    (error) => !!first && error === first,
  );
});

test("a corrupted bound scratch never overwrites the old target", async () => {
  const { root } = dirs.fresh();
  const target = seedCacheFile(root.path, "asset.bin", "old");
  const original = statSync(target).ino;
  await assert.rejects(
    withBoardArtTransaction(root, (tx) => replaceBoardArtFile(tx, "asset.bin", Buffer.from("new")), {
      testHooks: {
        onBoundary(event) {
          if (event.phase !== "write-complete") return;
          const scratch = readdirSync(root.path).find((name) => name.startsWith(".cw-scratch-"));
          writeFileSync(join(root.path, scratch), "bad");
        },
      },
    }),
    { reason: "storage" },
  );
  assert.equal(readFileSync(target, "utf8"), "old");
  assert.equal(statSync(target).ino, original);
  assert.equal(existsSync(join(root.path, "replacement-active")), true);
});

test("removal snapshots evidence before I/O and rejects a new occupant after the unlink barrier", async () => {
  const { root } = dirs.fresh();
  const target = join(root.path, "owned.bin");
  const preserved = join(root.path, "preserved.bin");
  await assert.rejects(
    withBoardArtTransaction(
      root,
      async (tx) => {
        writeFileSync(target, "owned", { mode: 0o600 });
        const parent = await openBoardArtParent(tx);
        assert.ok(!("status" in parent));
        const file = await readBounded(parent, "owned.bin", 5);
        assert.equal(file.status, "present");
        const expected = { parentIdentity: { ...parent.identity }, identity: { ...file.identity } };
        const removal = removeDurably(parent, "owned.bin", expected);
        expected.identity.ino = "0";
        await removal;
      },
      {
        testHooks: {
          onBoundary(event) {
            if (event.phase !== "durable-removal" || event.boundary !== "before-unlink") return;
            renameSync(target, preserved);
            writeFileSync(target, "foreign", { mode: 0o600 });
          },
        },
      },
    ),
    { reason: "storage" },
  );
  assert.equal(readFileSync(preserved, "utf8"), "owned");
  assert.equal(readFileSync(target, "utf8"), "foreign");
});

test("the intact retiring unit is recoverable across repeated origin sync failures", async () => {
  const { root } = dirs.fresh();
  const retiring = join(root.path, "replacement-retiring");
  const options = {
    testHooks: {
      onBoundary(event) {
        if (event.phase === "evidence-retirement" && event.boundary === "before-parent-sync")
          throw new Error("stop before retirement sync");
      },
    },
  };
  await assert.rejects(
    withBoardArtTransaction(root, (tx) => replaceBoardArtFile(tx, "asset.bin", Buffer.from("applied")), options),
    { reason: "storage" },
  );
  const markers = readdirSync(retiring);
  assert.ok(markers.some((name) => name.startsWith(".cw-binding-")));
  assert.equal(existsSync(join(root.path, "replacement-active")), false);
  const target = join(root.path, "asset.bin");
  const original = statSync(target).ino;
  await assert.rejects(
    withBoardArtTransaction(root, () => assert.fail("retirement failed"), options),
    { reason: "storage" },
  );
  assert.deepEqual(readdirSync(retiring), markers);
  await withBoardArtTransaction(root, () => {
    assert.equal(existsSync(retiring), false);
    assert.equal(statSync(target).ino, original);
    assert.equal(readFileSync(target, "utf8"), "applied");
  });
});

test("a crash after scratch unlink retries against the original target parent", async () => {
  const { root } = dirs.fresh();
  const target = seedCacheFile(root.path, "asset.bin", "old");
  const original = statSync(target).ino;
  await assert.rejects(
    withBoardArtTransaction(root, (tx) => replaceBoardArtFile(tx, "asset.bin", Buffer.from("new")), {
      testHooks: {
        onBoundary(event) {
          if (event.phase === "write-complete") throw new Error("leave bound scratch");
        },
      },
    }),
    { reason: "storage" },
  );
  await crashAtBoundary(root.path, { phase: "durable-removal", boundary: "after-unlink", occurrence: 1 });
  assert.ok(readdirSync(root.path).every((name) => !name.startsWith(".cw-scratch-")));
  assert.ok(existsSync(join(root.path, "replacement-active")));
  await withBoardArtTransaction(root, () => {
    assert.equal(existsSync(join(root.path, "replacement-active")), false);
    assert.equal(readFileSync(target, "utf8"), "old");
    assert.equal(statSync(target).ino, original);
  });
});

test("cleanup evidence with a substituted claim token remains intact", async () => {
  const { root } = dirs.fresh();
  await assert.rejects(
    withBoardArtTransaction(root, (tx) => replaceBoardArtFile(tx, "asset.bin", Buffer.from("applied")), {
      testHooks: {
        onBoundary(event) {
          if (event.phase === "evidence-retirement" && event.boundary === "after-rename")
            throw new Error("leave cleanup evidence");
        },
      },
    }),
    { reason: "storage" },
  );
  const name = readdirSync(root.path).find((entry) => entry.startsWith(".cw-replacement-cleanup."));
  const parts = name.split(".");
  parts[3] = parts[3] === "0".repeat(32) ? "1".repeat(32) : "0".repeat(32);
  const foreign = join(root.path, parts.join("."));
  renameSync(join(root.path, name), foreign);
  const markers = readdirSync(foreign);
  await assert.rejects(
    withBoardArtTransaction(root, () => assert.fail("unknown owner")),
    { reason: "storage" },
  );
  assert.deepEqual(readdirSync(foreign), markers);
  assert.equal(readFileSync(join(root.path, "asset.bin"), "utf8"), "applied");
});

test("local drained proof cannot authorize a different owner marker", async () => {
  const { root } = dirs.fresh();
  let claim;
  await assert.rejects(
    withBoardArtTransaction(
      root,
      (tx) => {
        claim = tx.claim;
      },
      {
        testHooks: {
          beforeRelease() {
            throw new Error("leave release unconfirmed");
          },
        },
      },
    ),
    { reason: "storage" },
  );
  const original = join(claim.path, `.cw-owner-${claim.pid}.${claim.token}`);
  const otherToken = claim.token === "0".repeat(32) ? "1".repeat(32) : "0".repeat(32);
  const foreign = join(claim.path, `.cw-owner-${claim.pid}.${otherToken}`);
  renameSync(original, foreign);
  await assert.rejects(
    withBoardArtTransaction(root, () => assert.fail("changed owner")),
    { reason: "storage" },
  );
  assert.equal(existsSync(join(claim.path, ".cw-next", "claim")), false);
  renameSync(foreign, original);
  await withBoardArtTransaction(root, () => undefined);
});
