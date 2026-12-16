import assert from "node:assert/strict";
import { fork } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { watch } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { boardArtRoot, encodeStageIdentities } from "../board-art-cache-root.mjs";
import { useTempDir } from "./launcher-fixture.mjs";

export function deferred() {
  let resolve = () => {};
  /** @type {Promise<void>} */
  const promise = new Promise((finish) => {
    resolve = () => finish();
  });
  return { promise, resolve };
}

/** @param {string} parent @param {number} mode */
export function privateMkdir(parent, mode = 0o700) {
  mkdirSync(parent, { recursive: true, mode });
  chmodSync(parent, mode);
  return parent;
}

/** Create per-invocation hooks that match exact scoped selectors. @param {Array<{phase:string,boundary:string,target?:string,identity?:object,occurrence:number,throwCode?:string}>} selectors @param {(event:any)=>Promise<void>|void} [onMatch] */
export function scopedBoundaryHooks(selectors, onMatch = () => {}) {
  const counts = new Map();
  return {
    async onBoundary(event) {
      for (const selector of selectors) {
        const key = JSON.stringify(selector);
        const matches =
          event.phase === selector.phase &&
          event.boundary === selector.boundary &&
          (selector.target === undefined || event.target === selector.target) &&
          (selector.identity === undefined || JSON.stringify(event.identity) === JSON.stringify(selector.identity));
        if (!matches) continue;
        const occurrence = (counts.get(key) ?? 0) + 1;
        counts.set(key, occurrence);
        if (occurrence !== selector.occurrence) continue;
        await onMatch(event);
        if (selector.throwCode)
          throw Object.assign(new Error("injected boundary failure"), { code: selector.throwCode });
      }
    },
  };
}

/** One private fixture base per suite. */
export function useBoardCacheDirs() {
  const temp = useTempDir();
  return {
    fresh() {
      const base = realpathSync(privateMkdir(temp.fresh()));
      const cache = privateMkdir(join(base, "cache"));
      return { base, cache, root: boardArtRoot("https://example.test/", { HOME: base, XDG_CACHE_HOME: cache }) };
    },
  };
}
/** @param {string} rootPath */
export function spawnTransactionWorker(rootPath) {
  return spawnWorker(["--transaction-worker", rootPath], "entered");
}
/** @param {string} rootPath
 * @param {{phase:string,boundary:string,target?:string,identity?:object,occurrence:number,throwCode?:string,action?:{type:string,target:string,bytesBase64:string}}} selector
 */
export function spawnBoundaryWorker(rootPath, selector) {
  return spawnWorker(["--boundary-worker", rootPath, JSON.stringify(selector)], "ready", selector);
}

/** @param {string[]} args @param {string} readyType @param {object} [selector] */
function spawnWorker(args, readyType, selector) {
  const child = fork(fileURLToPath(import.meta.url), args, { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const waitFor = (type, ms = 5000) =>
    new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        child.off("message", onMessage).off("exit", onExit).off("error", fail);
      };
      const fail = (error) => {
        cleanup();
        reject(error);
      };
      const timer = setTimeout(() => fail(new Error(`boundary worker timed out: ${type}`)), ms);
      const onExit = (code, signal) => fail(new Error(`boundary worker exited before ${type}: ${code ?? signal}`));
      const onMessage = (message) => {
        if (message?.type === "failed") fail(new Error(`boundary worker failed: ${message.message}`));
        if (message?.type !== type) return;
        cleanup();
        resolve(message);
      };
      child.on("message", onMessage).once("exit", onExit).once("error", fail);
    });
  const ready = waitFor(readyType);
  void ready.catch(() => {});
  const finished = waitFor("finished");
  void finished.catch(() => {});
  return {
    child,
    ready,
    finished,
    continue() {
      child.send({ type: "continue", selector });
    },
    async reap(/** @type {NodeJS.Signals} */ signal = "SIGTERM") {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", resolve);
        if (child.exitCode === null) child.kill(signal);
      });
    },
  };
}
/** @param {ReturnType<typeof useBoardCacheDirs>} dirs */
export function testDisappearingContender(dirs) {
  for (const preSeal of [true, false])
    test(`intent discovery retries after contender rollback (pre-seal: ${preSeal})`, async () => {
      const { withBoardArtTransaction } = await import("../board-art-cache-transaction.mjs");
      const { root } = dirs.fresh();
      await withBoardArtTransaction(root, () => {});
      const worker = spawnBoundaryWorker(root.path, {
        phase: preSeal ? "claim-staging" : "successor-publication",
        boundary: preSeal ? "before-open" : "before-install",
        occurrence: preSeal ? 2 : 1,
      });
      try {
        await worker.ready;
        const claims = join(root.path, ".cw-claims");
        const staged = findCacheEntry(claims, new RegExp(`^\\.cw-owner-${worker.child.pid}\\.`));
        let interleaved = false;
        const selector = { phase: "intent-discovery", boundary: "before-owner-read", target: staged, occurrence: 1 };
        const testHooks = scopedBoundaryHooks([selector], async () => {
          const events = watch(claims, { signal: AbortSignal.timeout(1500) });
          const gone = (async () => {
            for await (const { filename } of events) if (filename === basename(staged) && !existsSync(staged)) return;
          })();
          worker.continue();
          await gone;
          interleaved = true;
        });
        await withBoardArtTransaction(root, () => assert.ok(interleaved), { testHooks });
        assert.equal((await worker.finished).value, "boundary-complete");
      } finally {
        await worker.reap();
      }
    });
}

/** Move the original aside and return the replacement's inode. @param {string} path @param {string} saved */
export function substituteDirectory(path, saved) {
  renameSync(path, saved);
  mkdirSync(path, { mode: 0o700 });
  return statSync(path, { bigint: true }).ino;
}

/** @param {string} rootPath @param {Parameters<typeof spawnBoundaryWorker>[1]} selector */
export async function crashAtBoundary(rootPath, selector) {
  const worker = spawnBoundaryWorker(rootPath, selector);
  try {
    const { event } = await worker.ready;
    return event;
  } finally {
    await worker.reap("SIGKILL");
    assert.throws(() => process.kill(worker.child.pid, 0), { code: "ESRCH" });
  }
}

if (process.send && ["--transaction-worker", "--boundary-worker"].includes(process.argv[2])) {
  const { withBoardArtTransaction } = await import("../board-art-cache-transaction.mjs");
  const root = { canonicalOrigin: "https://example.test", path: process.argv[3] };
  const selector = JSON.parse(process.argv[4] ?? "null");
  const pause = (ready) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("IPC continuation timed out")), 5000);
      const receive = (message) => {
        if (message?.type !== "continue" || JSON.stringify(message.selector ?? null) !== JSON.stringify(selector))
          return;
        clearTimeout(timer);
        process.off("message", receive);
        resolve(undefined);
      };
      process.on("message", receive);
      process.send?.(ready);
    });
  const callback = async (tx) => {
    if (!selector) return pause({ type: "entered" });
    if (selector.action?.type !== "replace") return "boundary-complete";
    const { replaceBoardArtFile } = await import("../board-art-cache-replace.mjs");
    const { target, bytesBase64 } = selector.action;
    return replaceBoardArtFile(tx, target, Buffer.from(bytesBase64, "base64"));
  };
  const testHooks = selector ? scopedBoundaryHooks([selector], (event) => pause({ type: "ready", event })) : undefined;
  try {
    const value = await withBoardArtTransaction(root, callback, { testHooks });
    process.send?.({ type: "finished", value });
    if (!selector) process.on("message", () => {});
  } catch (error) {
    process.send?.({ type: "failed", message: String(error) });
    process.exitCode = 1;
  }
}

/** @param {ReturnType<typeof useBoardCacheDirs>} dirs */
export function testPartialClaimStages(dirs) {
  for (const mode of ["empty", "pre-open", "owned", "substituted", "partial"]) {
    test(`dead pre-seal claim-stage recovery with entry state ${mode}`, async () => {
      const { withBoardArtTransaction } = await import("../board-art-cache-transaction.mjs");
      const { root } = dirs.fresh();
      const { target: stage, identity } = await crashAtBoundary(root.path, {
        phase: "claim-staging",
        boundary:
          mode === "empty"
            ? "after-mkdir"
            : ["pre-open", "partial"].includes(mode)
              ? "before-open"
              : "before-owner-sync",
        occurrence: mode === "partial" ? 4 : 1,
      });
      const claims = join(root.path, ".cw-claims");
      const stagePath = findCacheEntry(claims, /^\.cw-stage-building-\d+\.[a-f0-9]{32}$/);
      assert.equal(statSync(stage, { bigint: true }).ino.toString(), identity.ino);
      const owner = basename(stagePath).replace(".cw-stage-building-", ".cw-owner-");
      const slot = join(claims, owner, ".cw-next");
      const saved = join(root.path, "saved-slot");
      let foreign = mode === "empty" ? substituteDirectory(stagePath, saved) : undefined;
      let synced = false;
      const recover = () =>
        withBoardArtTransaction(
          root,
          () => {
            assert.notEqual(mode, "substituted");
            assert.equal(synced, true);
            assert.equal(existsSync(stagePath), false);
          },
          {
            testHooks: {
              onBoundary(event) {
                if (event.phase !== "claim-stage-retirement") return;
                if (event.boundary === "before-remove" && event.target === slot && mode === "substituted" && !foreign)
                  foreign = substituteDirectory(slot, saved);
                if (event.boundary === "after-parent-sync") {
                  assert.equal(event.target, join(root.path, ".cw-claims"));
                  synced = true;
                }
              },
            },
          },
        );
      if (!["empty", "substituted"].includes(mode)) await recover();
      else {
        await assert.rejects(recover(), { reason: "storage" });
        await assert.rejects(recover(), { reason: "storage" });
        assert.ok(foreign && existsSync(saved));
        assert.equal(statSync(mode === "empty" ? stagePath : slot, { bigint: true }).ino, foreign);
      }
    });
  }
}

/** @param {ReturnType<typeof useBoardCacheDirs>} dirs */
export function testPreOpenClaimIdentity(dirs) {
  test("a pre-open claim-stage failure retains the original identity through retry", async () => {
    const { withBoardArtTransaction } = await import("../board-art-cache-transaction.mjs");
    const { root } = dirs.fresh();
    const saved = join(root.path, "saved-stage");
    const unexpected = () => assert.fail("substituted stage admitted");
    let stage, foreign, original;
    await assert.rejects(
      withBoardArtTransaction(root, unexpected, {
        testHooks: {
          onBoundary(event) {
            if (event.phase !== "claim-staging" || event.boundary !== "before-open") return;
            stage = event.target;
            original = statSync(stage, { bigint: true }).ino;
            foreign = substituteDirectory(stage, saved);
            throw new Error("open failed after stage substitution");
          },
        },
      }),
      { reason: "storage" },
    );
    await assert.rejects(withBoardArtTransaction(root, unexpected), { reason: "storage" });
    assert.equal(statSync(stage, { bigint: true }).ino, foreign);
    assert.equal(statSync(saved, { bigint: true }).ino, original);
    renameSync(stage, join(root.path, "foreign-stage"));
    renameSync(saved, stage);
    await withBoardArtTransaction(root, () => assert.equal(existsSync(stage), false));
  });
}

/** @param {string} rootPath @param {string} boundary */
export async function crashDuringIntentPublication(rootPath, boundary) {
  const { target: stage, identity } = await crashAtBoundary(rootPath, {
    phase: "intent-publication",
    boundary,
    occurrence: 1,
    action: { type: "replace", target: "unpublished.bin", bytesBase64: Buffer.from("payload").toString("base64") },
  });
  const original = statSync(stage, { bigint: true }).ino;
  assert.equal(original.toString(), identity.ino);
  const owner = (boundary === "before-phase-publication" ? dirname(stage) : stage)
    .split(/(?:\.cw-owner-|\.cw-intent-stage-)/)
    .at(-1);
  return { stage, original, owner: owner.split(".").slice(0, 2).join(".") };
}

/** @param {string} root @param {string} name @param {Buffer|string} bytes */
export function seedCacheFile(root, name, bytes) {
  privateMkdir(root);
  const target = join(root, name);
  writeFileSync(target, bytes, { mode: 0o600 });
  return target;
}

/** @param {string} parent @param {RegExp} pattern */
export function findCacheEntry(parent, pattern) {
  const name = readdirSync(parent).find((entry) => pattern.test(entry));
  assert.ok(name, `expected cache entry matching ${pattern}`);
  return join(parent, name);
}

/** Replace an individual proof with one that names the substituted inode. @param {string} marker @param {string} saved */
export function substituteCleanupProof(marker, saved) {
  const unit = dirname(marker);
  const name = basename(marker);
  const proof = readdirSync(unit).find((entry) => entry.startsWith(".cw-p-") && entry.endsWith(`.${name}`));
  assert.ok(proof);
  renameSync(join(unit, proof), saved);
  const { dev, ino } = statSync(marker, { bigint: true });
  const staged = privateMkdir(join(unit, "staged-proof"));
  const restored = statSync(staged, { bigint: true });
  const identity = encodeStageIdentities([{ dev: String(restored.dev), ino: String(restored.ino) }]);
  renameSync(staged, join(unit, `.cw-p-${identity}.${dev}.${ino}.${name}`));
}

/** @param {string} root @param {string} owner */
export function assertRetainedRelease(root, owner) {
  const claims = join(root, ".cw-claims");
  const retained = readdirSync(claims).find(
    (name) => name === `.cw-owner-${owner}` || name.startsWith(`.cw-retired-${owner}.`),
  );
  assert.ok(retained);
  return statSync(join(claims, retained, ".cw-released"), { bigint: true }).ino;
}

/** Locate the data unit for the current phase in a disposable fixture. */
export function replacementEvidence(root, phase) {
  const stage = readdirSync(root).find((name) => name.startsWith(".cw-intent-stage-"));
  if (!stage) return undefined;
  const unit = join(root, stage);
  if (!phase) return unit;
  const entries = readdirSync(unit);
  const latest = [
    "replacement-active",
    "replacement-retiring",
    ".cw-replacement-cleanup.applied",
    ".cw-replacement-cleanup.unapplied",
    ".cw-replacement-cleanup.done",
  ].findLast((name) => entries.some((entry) => entry.startsWith(`.cw-phase.${name}.`)));
  return latest === phase ? unit : undefined;
}

/** @param {ReturnType<typeof useBoardCacheDirs>} dirs */
export function testNativeCallbackPromise(dirs) {
  test("a pending native callback promise retains the claim with an overridden then", async () => {
    const { withBoardArtTransaction } = await import("../board-art-cache-transaction.mjs");
    const { root } = dirs.fresh();
    const entered = deferred();
    const result = deferred();
    const value = {};
    const pending = result.promise.then(() => value);
    Object.defineProperty(pending, Promise.prototype.then.name, { get: () => assert.fail("native await read then") });
    const first = withBoardArtTransaction(root, () => {
      entered.resolve();
      return pending;
    });
    void first.catch(() => {});
    await entered.promise;
    try {
      await assert.rejects(withBoardArtTransaction(root, assert.fail, { timeoutMs: 40 }), {
        reason: "transaction-timeout",
      });
    } finally {
      result.resolve();
    }
    assert.equal(await first, value);
  });
}
