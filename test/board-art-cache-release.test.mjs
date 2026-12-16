import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { replaceBoardArtFile } from "../board-art-cache-replace.mjs";
import { withBoardArtTransaction } from "../board-art-cache-transaction.mjs";
import { sha256 } from "../board-art-contract.mjs";
import {
  assertRetainedRelease,
  findCacheEntry,
  replacementEvidence,
  scopedBoundaryHooks,
  seedCacheFile,
  substituteDirectory,
  useBoardCacheDirs,
} from "./board-cache-helpers.mjs";

const dirs = useBoardCacheDirs();
for (const role of ["release", "checkpoint", "record", "rival-checkpoint", "after-start"])
  test(`original ${role} proof survives dependent replacement and compaction`, async () => {
    const { root } = dirs.fresh();
    const claims = join(root.path, ".cw-claims");
    const failure = { phase: "partial-write", boundary: "before", occurrence: 1, throwCode: "EIO" };
    await assert.rejects(
      withBoardArtTransaction(root, (tx) => replaceBoardArtFile(tx, "dependent.bin", Buffer.from("payload")), {
        testHooks: scopedBoundaryHooks([failure]),
      }),
      { reason: "storage" },
    );
    assert.ok(replacementEvidence(root.path, "replacement-active"));
    const owner = findCacheEntry(claims, /^\.cw-owner-/).split(".cw-owner-")[1];
    let proof, foreign;
    const saved = join(root.path, "original-release");
    const rival = role === "rival-checkpoint";
    const interrupted = role === "after-start" && new Error("interrupted before retirement publication");
    const phase = rival || interrupted ? "claim-retirement" : "release-retirement";
    const boundary = rival ? "before-checkpoint" : interrupted ? "after-start-sync" : "before-remove";
    const testHooks = scopedBoundaryHooks([{ phase, boundary, occurrence: 1 }], ({ target }) => {
      proof = ["checkpoint", "record"].includes(role) ? findCacheEntry(claims, /^\.cw-retire-proof-/) : target;
      if (role === "record") proof = findCacheEntry(proof, /^\.cw-retire-record-/);
      if (rival) mkdirSync(proof, { mode: 0o700 });
      foreign = rival ? statSync(proof, { bigint: true }).ino : substituteDirectory(proof, saved);
      if (interrupted) throw interrupted;
    });
    for (const options of [{ testHooks }, {}]) {
      await assert.rejects(withBoardArtTransaction(root, assert.fail, options), (/** @type {any} */ error) => {
        assert.equal(error.reason, "storage");
        if (options.testHooks && rival) assert.equal(error.cause?.code, "EEXIST");
        if (options.testHooks && interrupted) assert.equal(error.cause, interrupted);
        return true;
      });
      assert.equal(statSync(proof, { bigint: true }).ino, foreign);
      if (role !== "release") assertRetainedRelease(root.path, owner);
    }
    rmSync(proof, { recursive: true });
    if (!rival && !interrupted) renameSync(saved, proof);
    await withBoardArtTransaction(root, () => assert.equal(replacementEvidence(root.path), undefined));
    assert.equal(readdirSync(claims).filter((name) => name.startsWith(".cw-owner-")).length, 1);
  });
test("durable removal requires and uses original parent and file evidence", async () => {
  const { root } = dirs.fresh();
  seedCacheFile(root.path, "owned.bin", "owned");
  const result = await withBoardArtTransaction(root, async (tx) => {
    const parent = await tx.openParent("");
    const file = await tx.read(parent, "owned.bin", 5);
    assert.equal(file.status, "present");
    const evidence = {
      parentIdentity: parent.identity,
      identity: file.identity,
      content: { bytes: file.bytes.length, sha256: sha256(file.bytes) },
    };
    return tx.remove(parent, "owned.bin", evidence);
  });
  assert.deepEqual(result, { status: "removed" });
});
test("post-unlink failure retries against the same parent and file evidence", async () => {
  const { root } = dirs.fresh();
  seedCacheFile(root.path, "retry.bin", "retry");
  const evidence = await withBoardArtTransaction(root, async (tx) => {
    const parent = await tx.openParent("");
    const file = await tx.read(parent, "retry.bin", 5);
    if (file.status !== "present") throw new Error("fixture file is missing");
    return {
      parentIdentity: parent.identity,
      identity: file.identity,
      content: { bytes: 5, sha256: sha256(file.bytes) },
    };
  });
  await assert.rejects(
    withBoardArtTransaction(
      root,
      async (tx) => {
        const parent = await tx.openParent("");
        await assert.rejects(tx.remove(parent, "retry.bin", evidence), { reason: "storage" });
        await assert.rejects(replaceBoardArtFile(tx, "other.bin", Buffer.from("new")), { reason: "invalid-input" });
      },
      {
        testHooks: {
          onBoundary(event) {
            if (event.phase === "durable-removal" && event.boundary === "after-unlink")
              throw new Error("stop after unlink");
          },
        },
      },
    ),
    (/** @type {any} */ error) => error.reason === "storage",
  );
  assert.equal(existsSync(join(root.path, "retry.bin")), false);
  const retried = await withBoardArtTransaction(root, async (tx) =>
    tx.remove(await tx.openParent(""), "retry.bin", evidence),
  );
  assert.deepEqual(retried, { status: "already-absent" });
});
test("durable removal rejects a substituted parent after unlink", async () => {
  const { root } = dirs.fresh();
  seedCacheFile(join(root.path, "nested"), "owned.bin", "owned");
  const evidence = await withBoardArtTransaction(root, async (tx) => {
    const parent = await tx.openParent("nested");
    const file = await tx.read(parent, "owned.bin", 5);
    if (file.status !== "present") throw new Error("fixture file is missing");
    return {
      parentIdentity: parent.identity,
      identity: file.identity,
      content: { bytes: 5, sha256: sha256(file.bytes) },
    };
  });
  let substituted = false;
  await assert.rejects(
    withBoardArtTransaction(root, async (tx) => tx.remove(await tx.openParent("nested"), "owned.bin", evidence), {
      testHooks: {
        onBoundary(event) {
          if (event.phase === "durable-removal" && event.boundary === "after-unlink") {
            renameSync(join(root.path, "nested"), join(root.path, "original-parent"));
            mkdirSync(join(root.path, "nested"), { mode: 0o700 });
            substituted = true;
          }
        },
      },
    }),
    (/** @type {any} */ error) => error.reason === "storage",
  );
  assert.equal(substituted, true);
  assert.equal(existsSync(join(root.path, "original-parent", "owned.bin")), false);
  assert.equal(existsSync(join(root.path, "nested", "owned.bin")), false);
});
test("transaction drains registered operation and releases before returning", async () => {
  const { root } = dirs.fresh();
  let released = false;
  const result = await withBoardArtTransaction(root, async (tx) => {
    tx.run(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    return "settled";
  });
  assert.equal(result, "settled");
  released = true;
  assert.equal(released, true);
});
test("all parent closes precede release and aggregate original failures in order", async () => {
  const { root } = dirs.fresh();
  const firstFailure = new Error("first close");
  const secondFailure = { close: "second" };
  const releaseFailure = new Error("release");
  const order = [];
  let closeNumber = 0;
  let closeFaultsArmed = false;
  await assert.rejects(
    withBoardArtTransaction(
      root,
      async (tx) => {
        await tx.openParent("");
        await tx.openParent("");
        closeFaultsArmed = true;
        return "callback fulfilled";
      },
      {
        testHooks: {
          onBoundary(event) {
            if (closeFaultsArmed && event.phase === "parent-close") {
              closeNumber++;
              order.push(`close-${closeNumber}`);
              throw closeNumber === 1 ? firstFailure : secondFailure;
            }
          },
          beforeRelease() {
            order.push("release");
            throw releaseFailure;
          },
        },
      },
    ),
    (/** @type {any} */ error) => {
      assert.equal(error.reason, "storage");
      assert.ok(error.cause instanceof AggregateError);
      assert.deepEqual(error.cause.errors, [firstFailure, secondFailure, releaseFailure]);
      return true;
    },
  );
  assert.deepEqual(order, ["close-1", "close-2", "release"]);
});
test("close and release failures retain callback identity and finalization order", async () => {
  const { root } = dirs.fresh();
  const callbackFailure = { callback: "failed" };
  const firstCloseFailure = new AggregateError(["nested"], "first close");
  const secondCloseFailure = undefined;
  const releaseFailure = new Error("release");
  const order = [];
  let closeNumber = 0;
  let closeFaultsArmed = false;
  await assert.rejects(
    withBoardArtTransaction(
      root,
      async (tx) => {
        await tx.openParent("");
        await tx.openParent("");
        closeFaultsArmed = true;
        throw callbackFailure;
      },
      {
        testHooks: {
          onBoundary(event) {
            if (closeFaultsArmed && event.phase === "parent-close") {
              closeNumber++;
              order.push(`close-${closeNumber}`);
              throw closeNumber === 1 ? firstCloseFailure : secondCloseFailure;
            }
          },
          beforeRelease() {
            order.push("release");
            throw releaseFailure;
          },
        },
      },
    ),
    (/** @type {any} */ error) => {
      assert.equal(error.reason, "storage");
      assert.equal(error.callbackError, callbackFailure);
      assert.equal(error.cause, error.finalizationError);
      assert.ok(error.finalizationError.cause instanceof AggregateError);
      assert.deepEqual(error.finalizationError.cause.errors, [firstCloseFailure, secondCloseFailure, releaseFailure]);
      return true;
    },
  );
  assert.deepEqual(order, ["close-1", "close-2", "release"]);
});
test("a confirmed release succeeds even if pin cleanup must be retried", async () => {
  const { root } = dirs.fresh();
  const value = {};
  let marker;
  const testHooks = {
    onBoundary(event) {
      if (event.phase !== "claim-finalization" || event.boundary !== "before-unpin") return;
      marker = event.target;
      throw new Error("pin cleanup failed");
    },
  };
  assert.equal(await withBoardArtTransaction(root, () => value, { testHooks }), value);
  assert.ok(marker && existsSync(marker));
  await withBoardArtTransaction(root, () => {
    assert.equal(existsSync(marker), false);
    assert.ok(readdirSync(join(root.path, ".cw-claims")).every((name) => !name.startsWith(".cw-retired-")));
  });
});
for (const boundary of ["before-open", "before-identity-read", "before-owner-sync", "after-owner-build"]) {
  test(`a live process reclaims its failed claim stage at ${boundary}`, async () => {
    const { root } = dirs.fresh();
    let stage;
    const claims = join(root.path, ".cw-claims");
    await assert.rejects(
      withBoardArtTransaction(root, () => assert.fail("failed stage acquired"), {
        testHooks: {
          onBoundary(event) {
            if (event.phase === "claim-staging" && event.boundary === boundary) {
              stage = event.target;
              throw new Error("claim staging failed");
            }
            if (event.phase === "claim-stage-retirement" && event.boundary === "before-remove") {
              throw new Error("cleanup failed");
            }
          },
        },
      }),
      { reason: "storage" },
    );
    assert.ok(stage && existsSync(stage));
    await withBoardArtTransaction(root, () => {
      assert.equal(existsSync(stage), false);
      assert.equal(readdirSync(claims).filter((name) => name.startsWith(".cw-owner-")).length, 1);
      assert.ok(readdirSync(claims).every((name) => !name.startsWith(".cw-stage-")));
    });
  });
}

test("an unpublished intent-shaped directory without ownership proof is preserved", async () => {
  const { root } = dirs.fresh();
  const owner = await withBoardArtTransaction(root, (tx) => `${tx.claim.pid}.${tx.claim.token}`);
  for (const prefix of [".cw-intent-stage-", ".cw-intent-building-"]) {
    const stage = join(root.path, `${prefix}malformed`);
    const marker = join(stage, ".cw-intent-000-eyJ2ZXJzaW9uIjox");
    mkdirSync(marker, { recursive: true, mode: 0o700 });
    await assert.rejects(withBoardArtTransaction(root, assert.fail), { reason: "storage" });
    assert.ok(existsSync(marker));
    assertRetainedRelease(root.path, owner);
    rmSync(stage, { recursive: true });
  }
});
test("a reconciliation failure releases its published claim before returning", async () => {
  const { root } = dirs.fresh();
  const active = join(root.path, "replacement-active");
  mkdirSync(join(active, "unexpected"), { recursive: true, mode: 0o700 });
  await assert.rejects(withBoardArtTransaction(root, assert.fail), { reason: "storage" });
  rmSync(active, { recursive: true, force: true });
  assert.equal(await withBoardArtTransaction(root, () => "recovered"), "recovered");
});
test("a failed reconciliation release retains the exact claim for same-process retry", async () => {
  const { root } = dirs.fresh();
  const active = join(root.path, "replacement-active");
  mkdirSync(join(active, "unexpected"), { recursive: true, mode: 0o700 });
  const releaseFailure = new Error("release marker sync failed");
  let failRelease = true;
  const options = {
    testHooks: {
      beforeRelease() {
        if (failRelease) {
          failRelease = false;
          throw releaseFailure;
        }
      },
    },
  };
  await assert.rejects(
    withBoardArtTransaction(root, () => assert.fail("reconciliation must block callback"), options),
    (/** @type {any} */ error) =>
      error.reason === "storage" &&
      error.callbackError?.reason === "storage" &&
      error.finalizationError?.cause === releaseFailure &&
      error.cause === error.finalizationError,
  );
  rmSync(active, { recursive: true, force: true });
  let entered = false;
  await withBoardArtTransaction(
    root,
    () => {
      entered = true;
    },
    options,
  );
  assert.equal(entered, true);
});
test("a failed release retains drained local proof for the same-process retry", async () => {
  const { root } = dirs.fresh();
  let failRelease = true;
  let predecessor;
  const releaseFailure = new Error("release sync injection");
  const options = {
    testHooks: {
      onBoundary(event) {
        if (!predecessor || event.phase !== "transaction") return;
        assert.ok(existsSync(join(predecessor.path, ".cw-next", "claim")));
        assert.ok(existsSync(join(predecessor.path, ".cw-released")));
      },
      beforeRelease() {
        if (failRelease) {
          failRelease = false;
          throw releaseFailure;
        }
      },
    },
  };
  await assert.rejects(
    withBoardArtTransaction(
      root,
      (tx) => {
        predecessor = tx.claim;
      },
      options,
    ),
    (/** @type {any} */ error) => error.reason === "storage" && error.cause === releaseFailure,
  );
  let entered = false;
  assert.equal(
    await withBoardArtTransaction(
      root,
      (tx) => {
        assert.notEqual(tx.claim.token, predecessor.token);
        entered = true;
        return "retried";
      },
      options,
    ),
    "retried",
  );
  assert.equal(entered, true);
});
