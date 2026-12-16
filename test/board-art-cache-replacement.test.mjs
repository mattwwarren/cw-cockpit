import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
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
  replacementEvidence,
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
  "anchor-retirement": "after-checkpoint",
  "release-retirement": "before-remove",
  "final-claim-scan": "before-owner-read",
};
const intentCases = {
  initial: "after-initial-create",
  "initial-empty": "before-initial-checkpoint",
  "initial-substitute-empty": "before-initial-checkpoint",
  "phase-substitute": "before-phase-publication",
  "initial-substitute": "after-initial-create",
  "chunk-building": "before-chunk-proof",
  "chunk-proof-building": "during-chunk-proof",
  "chunk-proof": "after-chunk-proof",
  "chunk-substitute": "after-chunk-proof",
};
for (const mode of ["recover", "substitute", ...Object.keys({ ...intentCases, ...restoreBoundaries })]) {
  test(`unpublished intent recovery with mode ${mode}`, async () => {
    const { root } = dirs.fresh();
    const target = seedCacheFile(root.path, "unpublished.bin", "old");
    const inode = statSync(target).ino;
    const boundary = intentCases[mode] ?? "after-stage-create";
    const { stage, original, owner } = await crashDuringIntentPublication(root.path, boundary);
    const saved = join(root.path, "saved-unit");
    const reject = (testHooks) =>
      assert.rejects(withBoardArtTransaction(root, assert.fail, { testHooks }), { reason: "storage" });
    if (mode === "initial-empty" || mode.includes("substitute")) {
      const foreign = mode === "initial-empty" ? original : substituteDirectory(stage, saved);
      await reject(undefined);
      assert.equal(statSync(stage, { bigint: true }).ino, foreign);
      if (mode !== "initial-empty") assert.equal(statSync(saved, { bigint: true }).ino, original);
    } else {
      if (mode in restoreBoundaries) {
        renameSync(stage, saved);
        let scans, release;
        const testHooks =
          mode !== "final-claim-scan"
            ? scopedBoundaryHooks([{ phase: mode, boundary: restoreBoundaries[mode], occurrence: 1 }], () =>
                renameSync(saved, stage),
              )
            : {
                onBoundary({ phase, target }) {
                  if (phase === "release-retirement") {
                    scans = 0;
                    release = assertRetainedRelease(root.path, owner);
                  }
                  if (scans !== undefined && phase === "intent-discovery" && target.endsWith(owner) && ++scans === 2)
                    renameSync(saved, stage);
                },
              };
        await reject(testHooks);
        assert.equal(statSync(stage, { bigint: true }).ino, original);
        const retained = assertRetainedRelease(root.path, owner);
        if (mode === "final-claim-scan") assert.equal(retained, release);
      }
      await withBoardArtTransaction(root, () => assert.equal(existsSync(stage), false));
    }
    assert.equal(statSync(target).ino, inode);
    assert.equal(readFileSync(target, "utf8"), "old");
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
    () => void bytes.fill(0x78),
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
  const testHooks = scopedBoundaryHooks(
    [
      { phase: "intent", boundary: "after", occurrence: 1 },
      { phase: "write-complete", boundary: "after", occurrence: 1 },
    ],
    ({ phase }) => {
      if (phase === "intent") bytes.fill(0x78);
      else throw new Error("stop after synced scratch");
    },
  );
  const replace = (tx) => replaceBoardArtFile(tx, "recovery.bin", bytes);
  await assert.rejects(withBoardArtTransaction(root, replace, { testHooks }), { reason: "storage" });
  assert.ok(replacementEvidence(root.path, "replacement-active"));
  await withBoardArtTransaction(root, () => {
    assert.equal(replacementEvidence(root.path, "replacement-active"), undefined);
    assert.equal(existsSync(join(root.path, "recovery.bin")), false);
  });
  assert.notDeepEqual(bytes, expected);
});
const retirementCases = {
  partial: "after-marker-unlink",
  done: "before-parent-sync",
  "done-proof": "before-parent-sync",
  "done-seal": "before-parent-sync",
  "rival-retiring": "before-retire",
  "rival-cleanup": "before-cleanup",
  "partial-swap": "after-marker-unlink",
  "cleanup-swap": "after-cleanup",
  "retiring-swap": "after-retire",
  "target-swap": "after-retire",
  "scratch-reappears": "after-retire",
  "cleanup-target": "after-cleanup",
  "cleanup-scratch": "after-cleanup",
  "active-intent": "before",
  "active-binding": "before",
  "pre-retirement": "after-parent-sync",
};
for (const [mode, boundary] of Object.entries(retirementCases)) {
  test(`replacement retirement with ${mode}`, async () => {
    const { root } = dirs.fresh();
    const active = mode.startsWith("active-");
    const phase = active ? "target-rename" : mode === "pre-retirement" ? "replacement-target" : "evidence-retirement";
    const done = mode.startsWith("done");
    const target = seedCacheFile(root.path, "retired.bin", "old");
    const oldInode = statSync(target).ino;
    const expected = Buffer.from("new");
    const saved = join(root.path, "saved");
    let unit, marker, foreign, original, scratch;
    const testHooks = scopedBoundaryHooks(
      [
        { phase: "scratch-binding", boundary: "after", occurrence: 1 },
        { phase: done ? "evidence-cleanup" : phase, boundary, occurrence: done ? 2 : 1 },
      ],
      ({ phase, target: destination }) => {
        if (phase === "scratch-binding") {
          scratch = findCacheEntry(root.path, /^\.cw-scratch-/);
          return;
        }
        unit = replacementEvidence(root.path);
        if (mode.startsWith("rival-")) {
          marker = destination;
          mkdirSync(marker, { mode: 0o700 });
          foreign = statSync(marker, { bigint: true }).ino;
          return;
        }
        if (mode === "partial" || done) throw new Error("stop during marker cleanup");
        if (mode.includes("scratch")) return void writeFileSync(scratch, "x", { mode: 0o600 });
        const swapsTarget = mode.includes("target");
        marker = swapsTarget
          ? target
          : findCacheEntry(unit, mode === "active-binding" ? /^\.cw-binding-/ : /^\.cw-intent-/);
        original = statSync(marker).ino;
        if (swapsTarget) {
          renameSync(target, saved);
          writeFileSync(target, expected, { mode: 0o600 });
          foreign = statSync(target, { bigint: true }).ino;
        } else foreign = substituteDirectory(marker, saved);
        if (mode === "cleanup-swap") substituteCleanupProof(marker, join(root.path, "saved-proof"));
      },
    );
    const replace = (tx) => replaceBoardArtFile(tx, "retired.bin", expected);
    await assert.rejects(withBoardArtTransaction(root, replace, { testHooks }), { reason: "storage" });
    assert.ok(unit && existsSync(unit));
    if (mode === "done-proof" || mode === "done-seal") {
      assert.equal(replacementEvidence(root.path, ".cw-replacement-cleanup.done"), unit);
      marker = findCacheEntry(unit, mode === "done-proof" ? /^\.cw-p-/ : /^\.cw-(proof|bound)-/);
      original = statSync(marker).ino;
      foreign = substituteDirectory(marker, saved);
    }
    if (["partial", "done"].includes(mode))
      await withBoardArtTransaction(root, () => assert.equal(existsSync(unit), false));
    else {
      await assert.rejects(
        withBoardArtTransaction(root, () => assert.fail("changed retirement state admitted")),
        { reason: "storage" },
      );
      if (marker) {
        assert.equal(statSync(marker, { bigint: true }).ino, foreign);
        if (original) assert.equal(statSync(saved).ino, original);
      } else assert.equal(readFileSync(scratch, "utf8"), "x");
    }
    assert.equal(readFileSync(target, "utf8"), active ? "old" : "new");
    if (active) {
      assert.equal(statSync(target).ino, oldInode);
      assert.deepEqual(readFileSync(scratch), expected);
    }
  });
}
test("a bound partial scratch is reconciled and blocks another mutation in its transaction", async () => {
  const { root } = dirs.fresh();
  const testHooks = scopedBoundaryHooks([
    { phase: "partial-write", boundary: "before", occurrence: 1, throwCode: "EIO" },
  ]);
  const write = (tx, name) => replaceBoardArtFile(tx, name, Buffer.from("payload"));
  await assert.rejects(
    withBoardArtTransaction(
      root,
      async (tx) => {
        await assert.rejects(write(tx, "partial.bin"), { reason: "storage" });
        const parent = await tx.openParent();
        const identity = parent.identity;
        await assert.rejects(tx.remove(parent, "other.bin", { parentIdentity: identity, identity }), {
          reason: "invalid-input",
        });
        await assert.rejects(write(tx, "other.bin"), { reason: "invalid-input" });
      },
      { testHooks },
    ),
    { reason: "storage" },
  );
  assert.ok(replacementEvidence(root.path, "replacement-active"));
  await withBoardArtTransaction(root, (tx) => replaceBoardArtFile(tx, "partial.bin", Buffer.from("recovered")));
  assert.equal(readFileSync(join(root.path, "partial.bin"), "utf8"), "recovered");
  assert.equal(replacementEvidence(root.path, "replacement-active"), undefined);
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
  const testHooks = scopedBoundaryHooks([{ phase: "write-complete", boundary: "after", occurrence: 1 }], () =>
    writeFileSync(findCacheEntry(root.path, /^\.cw-scratch-/), "bad"),
  );
  const replace = (tx) => replaceBoardArtFile(tx, "asset.bin", Buffer.from("new"));
  await assert.rejects(withBoardArtTransaction(root, replace, { testHooks }), { reason: "storage" });
  assert.equal(readFileSync(target, "utf8"), "old");
  assert.equal(statSync(target).ino, original);
  assert.ok(replacementEvidence(root.path, "replacement-active"));
});
test("removal snapshots evidence before I/O and rejects a new occupant after the unlink barrier", async () => {
  const { root } = dirs.fresh();
  const target = join(root.path, "owned.bin");
  const preserved = join(root.path, "preserved.bin");
  const testHooks = scopedBoundaryHooks(
    [{ phase: "durable-removal", boundary: "before-unlink", occurrence: 1 }],
    () => {
      renameSync(target, preserved);
      writeFileSync(target, "foreign", { mode: 0o600 });
    },
  );
  const remove = async (tx) => {
    writeFileSync(target, "owned", { mode: 0o600 });
    const parent = await openBoardArtParent(tx);
    assert.ok(!("status" in parent));
    const file = await readBounded(parent, "owned.bin", 5);
    assert.equal(file.status, "present");
    const expected = { parentIdentity: { ...parent.identity }, identity: { ...file.identity } };
    const removal = removeDurably(parent, "owned.bin", expected);
    expected.identity.ino = "0";
    await removal;
  };
  await assert.rejects(withBoardArtTransaction(root, remove, { testHooks }), { reason: "storage" });
  assert.equal(readFileSync(preserved, "utf8"), "owned");
  assert.equal(readFileSync(target, "utf8"), "foreign");
});
test("the intact retiring unit is recoverable across repeated origin sync failures", async () => {
  const { root } = dirs.fresh();
  const options = () => ({
    testHooks: scopedBoundaryHooks([
      { phase: "evidence-retirement", boundary: "before-parent-sync", occurrence: 1, throwCode: "EIO" },
    ]),
  });
  await assert.rejects(
    withBoardArtTransaction(root, (tx) => replaceBoardArtFile(tx, "asset.bin", Buffer.from("applied")), options()),
    { reason: "storage" },
  );
  const retiring = replacementEvidence(root.path, "replacement-retiring");
  assert.ok(retiring);
  const markers = readdirSync(retiring);
  assert.ok(markers.some((name) => name.startsWith(".cw-binding-")));
  assert.equal(replacementEvidence(root.path, "replacement-active"), undefined);
  const target = join(root.path, "asset.bin");
  const original = statSync(target).ino;
  await assert.rejects(withBoardArtTransaction(root, assert.fail, options()), { reason: "storage" });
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
  const testHooks = scopedBoundaryHooks([
    { phase: "write-complete", boundary: "after", occurrence: 1, throwCode: "EIO" },
  ]);
  const write = (tx) => replaceBoardArtFile(tx, "asset.bin", Buffer.from("new"));
  await assert.rejects(withBoardArtTransaction(root, write, { testHooks }), { reason: "storage" });
  await crashAtBoundary(root.path, { phase: "durable-removal", boundary: "after-unlink", occurrence: 1 });
  assert.ok(readdirSync(root.path).every((name) => !name.startsWith(".cw-scratch-")));
  assert.ok(replacementEvidence(root.path, "replacement-active"));
  await withBoardArtTransaction(root, () => {
    assert.equal(replacementEvidence(root.path, "replacement-active"), undefined);
    assert.equal(readFileSync(target, "utf8"), "old");
    assert.equal(statSync(target).ino, original);
  });
});
test("interrupted cleanup retains evidence on token or target substitution", async () => {
  const { root } = dirs.fresh();
  await crashAtBoundary(root.path, {
    phase: "evidence-retirement",
    boundary: "after-cleanup",
    occurrence: 1,
    action: { type: "replace", target: "asset.bin", bytesBase64: Buffer.from("applied").toString("base64") },
  });
  const cleanup = replacementEvidence(root.path, ".cw-replacement-cleanup.applied");
  assert.ok(cleanup);
  const foreign = cleanup.replace(
    /(\.cw-intent-stage-\d+\.)([a-f0-9]{32})/,
    (_, prefix, token) => prefix + (token === "0".repeat(32) ? "1".repeat(32) : "0".repeat(32)),
  );
  const markers = readdirSync(cleanup).sort();
  const retry = () => assert.rejects(withBoardArtTransaction(root, assert.fail), { reason: "storage" });
  renameSync(cleanup, foreign);
  await retry();
  assert.deepEqual(readdirSync(foreign).sort(), markers);
  renameSync(foreign, cleanup);
  const saved = join(root.path, "saved.bin");
  const target = join(root.path, "asset.bin");
  renameSync(target, saved);
  seedCacheFile(root.path, "asset.bin", "applied");
  await retry();
  assert.deepEqual(readdirSync(cleanup).sort(), markers);
  assert.notEqual(statSync(target).ino, statSync(saved).ino);
});
test("local drained proof cannot authorize a different owner marker", async () => {
  const { root } = dirs.fresh();
  let claim;
  const beforeRelease = () => Promise.reject(new Error("leave release unconfirmed"));
  const capture = (tx) => {
    claim = tx.claim;
  };
  await assert.rejects(withBoardArtTransaction(root, capture, { testHooks: { beforeRelease } }), { reason: "storage" });
  const original = join(claim.path, `.cw-owner-${claim.pid}.${claim.token}`);
  const otherToken = claim.token === "0".repeat(32) ? "1".repeat(32) : "0".repeat(32);
  const foreign = join(claim.path, `.cw-owner-${claim.pid}.${otherToken}`);
  renameSync(original, foreign);
  await assert.rejects(withBoardArtTransaction(root, assert.fail), { reason: "storage" });
  assert.equal(existsSync(join(claim.path, ".cw-next", "claim")), false);
  renameSync(foreign, original);
  await withBoardArtTransaction(root, () => undefined);
});
