import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openBoardArtParent, readBounded, removeDurably } from "../board-art-cache-fs.mjs";
import { replaceBoardArtFile } from "../board-art-cache-replace.mjs";
import { withBoardArtTransaction } from "../board-art-cache-transaction.mjs";
import {
  crashAtBoundary,
  spawnBoundaryWorker,
  spawnTransactionWorker,
  testDisappearingContender,
  testNativeCallbackPromise,
  useBoardCacheDirs,
} from "./board-cache-helpers.mjs";

const dirs = useBoardCacheDirs();
testNativeCallbackPromise(dirs);
testDisappearingContender(dirs);
test("transaction closes admission on synchronous return and thenable rejection", async () => {
  const { root } = dirs.fresh();
  const value = { exact: Symbol("result") };
  assert.equal(await withBoardArtTransaction(root, async () => value), value);
  const late = (tx) => Promise.resolve().then(() => replaceBoardArtFile(tx, "late.bin", Buffer.from("late")));
  let attempted;
  const attempt = (tx) => {
    attempted = late(tx);
    void attempted.catch(() => {});
  };
  const sync = withBoardArtTransaction(root, (tx) => {
    attempt(tx);
    return value;
  });
  assert.equal(await sync, value);
  await assert.rejects(attempted, { reason: "invalid-input" });
  const failure = new Error("thenable failed");
  const run = withBoardArtTransaction(root, (tx) => ({
    [Promise.prototype.then.name]() {
      queueMicrotask(() => attempt(tx));
      throw failure;
    },
  }));
  await assert.rejects(run, (error) => error === failure);
  await assert.rejects(attempted, { reason: "invalid-input" });
  assert.equal(existsSync(join(root.path, "late.bin")), false);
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
  await assert.rejects(withBoardArtTransaction(root, assert.fail, { timeoutMs: 0 }), { reason: "transaction-timeout" });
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
  const names = await withBoardArtTransaction(root, () => readdirSync(join(root.path, ".cw-claims")));
  assert.equal(names.filter((name) => /^\.cw-anchor-\d{20}$/.test(name)).length, 1);
  assert.equal(names.filter((name) => /^\.cw-owner-\d+\.[a-f0-9]{32}$/.test(name)).length, 1);
  assert.ok(names.every((name) => !name.startsWith(".cw-retire-") && !name.startsWith(".cw-stage-")));
  const worker = spawnTransactionWorker(root.path);
  try {
    await worker.ready;
    worker.continue();
    await worker.finished;
  } finally {
    await worker.reap();
  }
});
test("a visible release needs a successful predecessor sync before takeover", async () => {
  const { root } = dirs.fresh();
  const predecessor = spawnTransactionWorker(root.path);
  try {
    await predecessor.ready;
    predecessor.continue();
    await predecessor.finished;
    process.kill(predecessor.child.pid, 0);
    const claims = join(root.path, ".cw-claims");
    const owner = readdirSync(claims).find((name) => name.startsWith(".cw-owner-"));
    const proof = join(claims, owner, ".cw-released");
    let faulted = false;
    await assert.rejects(
      withBoardArtTransaction(root, () => assert.fail("release sync failed"), {
        testHooks: {
          onBoundary(event) {
            if (event.phase === "release-confirmation" && event.boundary === "before-sync") {
              faulted = true;
              throw new Error("injected predecessor sync failure");
            }
          },
        },
      }),
      { reason: "storage" },
    );
    assert.equal(faulted, true);
    assert.equal(existsSync(proof), true);
    await withBoardArtTransaction(root, () => undefined);
  } finally {
    await predecessor.reap();
  }
});
test("slot sync failure settles the installed successor under a live predecessor", async () => {
  const { root } = dirs.fresh();
  const predecessor = spawnTransactionWorker(root.path);
  try {
    await predecessor.ready;
    predecessor.continue();
    await predecessor.finished;
    process.kill(predecessor.child.pid, 0);
    await assert.rejects(
      withBoardArtTransaction(root, () => assert.fail("slot sync failed"), {
        testHooks: {
          onBoundary(event) {
            if (event.phase === "successor-publication" && event.boundary === "before-sync")
              throw new Error("injected slot sync failure");
          },
        },
      }),
      { reason: "storage" },
    );
    const worker = spawnTransactionWorker(root.path);
    try {
      await worker.ready;
      worker.continue();
      await worker.finished;
    } finally {
      await worker.reap();
    }
  } finally {
    await predecessor.reap();
  }
});
for (const [phase, boundary] of [
  ["anchor-publication", "before-rename"],
  ["anchor-retirement", "after-checkpoint"],
  ["anchor-retirement", "occupied-destination"],
]) {
  test(`anchor recovery at ${phase} ${boundary}`, async () => {
    const { root } = dirs.fresh();
    await withBoardArtTransaction(root, () => undefined);
    const claims = join(root.path, ".cw-claims");
    if (boundary === "occupied-destination") {
      const name = readdirSync(claims).find((entry) => /^\.cw-anchor-\d{20}$/.test(entry));
      const { dev, ino } = statSync(join(claims, name), { bigint: true });
      const retired = join(claims, `${name.replace(".cw-anchor-", ".cw-retired-anchor.")}.${dev}.${ino}`);
      mkdirSync(retired, { mode: 0o700 });
      const foreign = statSync(retired, { bigint: true }).ino;
      await assert.rejects(withBoardArtTransaction(root, assert.fail), { reason: "storage" });
      assert.equal(statSync(retired, { bigint: true }).ino, foreign);
      return;
    }
    await crashAtBoundary(root.path, { phase, boundary, occurrence: 1 });
    await withBoardArtTransaction(root, () => undefined);
    assert.equal(readdirSync(claims).filter((name) => /^\.cw-anchor-\d{20}$/.test(name)).length, 1);
  });
}
test("a claim delayed past the deadline after install is released without callback entry", async () => {
  const { root } = dirs.fresh();
  await withBoardArtTransaction(root, () => undefined);
  let blocked = false;
  await assert.rejects(
    withBoardArtTransaction(root, () => assert.fail("late callback"), {
      timeoutMs: 750,
      testHooks: {
        async onBoundary(event) {
          if (event.phase === "successor-publication" && event.boundary === "after-sync") {
            blocked = true;
            await delay(775);
          }
        },
      },
    }),
    { reason: "transaction-timeout" },
  );
  assert.equal(blocked, true);
  await withBoardArtTransaction(root, () => undefined);
});
test("direct filesystem entry points register work and close parents in admission order", async () => {
  const { root } = dirs.fresh();
  mkdirSync(join(root.path, "first"), { recursive: true, mode: 0o700 });
  mkdirSync(join(root.path, "second"), { mode: 0o700 });
  const order = [];
  let releaseFirst;
  const resume = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let retained;
  let read;
  let removed;
  const file = join(root.path, "second", "owned.bin");
  writeFileSync(file, "owned", { mode: 0o600 });
  await withBoardArtTransaction(
    root,
    async (tx) => {
      void openBoardArtParent(tx, "first");
      retained = await openBoardArtParent(tx, "second");
      const evidence = await readBounded(retained, "owned.bin", 5);
      assert.equal(evidence.status, "present");
      removed = removeDurably(retained, "owned.bin", {
        parentIdentity: retained.identity,
        identity: evidence.identity,
      });
      read = readBounded(retained, "missing.bin", 0);
      releaseFirst();
    },
    {
      testHooks: {
        async onBoundary(event) {
          if (event.phase === "parent-open" && event.target === join(root.path, "first")) await resume;
          if (event.phase === "parent-close") order.push(event.target);
        },
        beforeRelease() {
          order.push("release");
          assert.equal(existsSync(file), false);
        },
      },
    },
  );
  assert.deepEqual(await removed, { status: "removed" });
  assert.deepEqual(await read, { status: "missing" });
  assert.deepEqual(order, [join(root.path, "first"), join(root.path, "second"), "release"]);
  await assert.rejects(readBounded(retained, "missing.bin", 0), { reason: "invalid-input" });
});
