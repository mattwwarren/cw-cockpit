import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { withBoardArtTransaction } from "../board-art-cache-transaction.mjs";
import { spawnBoundaryWorker, spawnTransactionWorker, useBoardCacheDirs } from "./board-cache-helpers.mjs";

const dirs = useBoardCacheDirs();

test("transaction returns the callback value after durable release", async () => {
  const { root } = dirs.fresh();
  const value = { exact: Symbol("result") };
  assert.equal(await withBoardArtTransaction(root, async () => value), value);
});

test("same-origin recursion is rejected and callback failure is preserved", async () => {
  const { root } = dirs.fresh();
  const callbackFailure = new Error("callback");
  await assert.rejects(
    withBoardArtTransaction(root, async () => {
      await assert.rejects(
        withBoardArtTransaction(root, () => null),
        (/** @type {any} */ error) => error.reason === "invalid-input",
      );
      throw callbackFailure;
    }),
    (error) => error === callbackFailure,
  );
});

test("zero timeout expires before callback entry and invalid bounds fail as input", async () => {
  const { root } = dirs.fresh();
  let entered = false;
  await assert.rejects(
    withBoardArtTransaction(
      root,
      () => {
        entered = true;
      },
      { timeoutMs: 0 },
    ),
    (/** @type {any} */ error) => error.reason === "transaction-timeout",
  );
  assert.equal(entered, false);
  await assert.rejects(
    withBoardArtTransaction(root, () => null, { timeoutMs: -1 }),
    (/** @type {any} */ error) => error.reason === "invalid-input",
  );
  await assert.rejects(
    withBoardArtTransaction(root, () => null, { timeoutMs: 30_001 }),
    (/** @type {any} */ error) => error.reason === "invalid-input",
  );
});

test("an unawaited admitted rejection survives a fulfilled callback", async () => {
  const { root } = dirs.fresh();
  const failure = new Error("registered operation");
  await assert.rejects(
    withBoardArtTransaction(root, (tx) => {
      tx.run(async () => {
        throw failure;
      });
      return "callback result";
    }),
    (error) => error === failure,
  );
});

test("contenders time out without late entry and a later owner uses a successor claim", async () => {
  const { root } = dirs.fresh();
  let signalStarted;
  let releaseFirst;
  const started = new Promise((resolve) => {
    signalStarted = resolve;
  });
  const held = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  const first = withBoardArtTransaction(root, async () => {
    signalStarted();
    await held;
  });
  await started;
  let timedOutEntered = false;
  await assert.rejects(
    withBoardArtTransaction(
      root,
      () => {
        timedOutEntered = true;
      },
      { timeoutMs: 20 },
    ),
    (/** @type {any} */ error) => error.reason === "transaction-timeout",
  );
  assert.equal(timedOutEntered, false);
  releaseFirst();
  await first;
  let successorEntered = false;
  await withBoardArtTransaction(root, () => {
    successorEntered = true;
  });
  assert.equal(successorEntered, true);
});

test("a child process enters only after the exact predecessor durably releases", async () => {
  const { root } = dirs.fresh();
  let signalStarted;
  let releaseFirst;
  const started = new Promise((resolve) => {
    signalStarted = resolve;
  });
  const held = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  const first = withBoardArtTransaction(root, async () => {
    signalStarted();
    await held;
  });
  await started;
  const worker = spawnTransactionWorker(root.path);
  try {
    const enteredTooSoon = await Promise.race([
      worker.ready.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    assert.equal(enteredTooSoon, false);
    releaseFirst();
    await first;
    await worker.ready;
    worker.continue();
    await worker.finished;
  } finally {
    releaseFirst();
    await worker.reap();
  }
});

test("a child can be reaped at an exact transaction boundary and its successor recovers", async () => {
  const { root } = dirs.fresh();
  const worker = spawnBoundaryWorker(root.path, {
    phase: "transaction",
    boundary: "before-reconciliation",
    target: root.path,
    occurrence: 1,
  });
  try {
    const ready = await worker.ready;
    assert.equal(ready.event.phase, "transaction");
    assert.equal(ready.event.boundary, "before-reconciliation");
    assert.equal(ready.event.target, root.path);
    assert.equal(ready.event.occurrence, 1);
  } finally {
    await worker.reap();
  }
  let entered = false;
  await withBoardArtTransaction(root, () => {
    entered = true;
  });
  assert.equal(entered, true);
});

test("a contender paused at ESRCH rechecks a successor published while it was paused", async () => {
  const { root } = dirs.fresh();
  let finishFirst;
  let finishSecond;
  let enteredFirst;
  let enteredSecond;
  const firstReady = new Promise((resolve) => (enteredFirst = resolve));
  const secondReady = new Promise((resolve) => (enteredSecond = resolve));
  const firstHold = new Promise((resolve) => (finishFirst = resolve));
  const secondHold = new Promise((resolve) => (finishSecond = resolve));
  const first = withBoardArtTransaction(root, async () => {
    enteredFirst();
    await firstHold;
  });
  await firstReady;
  const claimsRoot = join(root.path, ".cw-claims");
  const ownerName = readdirSync(claimsRoot).find((name) => /^\.cw-owner-\d+\.[a-f0-9]{32}$/.test(name));
  assert.ok(ownerName);
  const contender = spawnBoundaryWorker(root.path, {
    phase: "claim-probe",
    boundary: "before",
    target: join(claimsRoot, ownerName),
    occurrence: 1,
  });
  try {
    const paused = await contender.ready;
    assert.equal(paused.event.target, join(claimsRoot, ownerName));
    assert.match(paused.event.identity.dev, /^(0|[1-9]\d{0,39})$/);
    assert.match(paused.event.identity.ino, /^(0|[1-9]\d{0,39})$/);
    finishFirst();
    await first;
    const second = withBoardArtTransaction(root, async () => {
      enteredSecond();
      await secondHold;
    });
    await secondReady;
    contender.continue();
    const enteredWhileSecondOwned = await Promise.race([
      contender.finished.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    assert.equal(enteredWhileSecondOwned, false);
    finishSecond();
    await second;
    await contender.finished;
  } finally {
    finishFirst();
    finishSecond();
    await contender.reap();
  }
});

test("durable anchors compact claim history across 280 transactions", async () => {
  const { root } = dirs.fresh();
  for (let index = 0; index < 280; index++) {
    await withBoardArtTransaction(root, () => index);
  }
  let entries;
  await withBoardArtTransaction(root, () => {
    entries = requireDirectoryNames(root.path);
  });
  const names = await entries;
  assert.equal(names.filter((name) => /^\.cw-anchor-\d{20}$/.test(name)).length, 1);
  assert.equal(names.filter((name) => /^\.cw-owner-\d+\.[a-f0-9]{32}$/.test(name)).length, 1);
  const worker = spawnTransactionWorker(root.path);
  try {
    await worker.ready;
    worker.continue();
    await worker.finished;
  } finally {
    await worker.reap();
  }
});

/** @param {string} root */
async function requireDirectoryNames(root) {
  const { readdir } = await import("node:fs/promises");
  return readdir(`${root}/.cw-claims`);
}
