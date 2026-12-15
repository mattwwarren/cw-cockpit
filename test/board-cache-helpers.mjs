import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { chmodSync, mkdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { boardArtRoot } from "../board-art-cache-root.mjs";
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

/** One private fixture base per suite. @param {string} [prefix] */
export function useBoardCacheDirs(prefix = "cw-board-cache-") {
  const temp = useTempDir();
  void prefix;
  return {
    fresh() {
      const base = realpathSync(privateMkdir(temp.fresh()));
      const cache = privateMkdir(join(base, "cache"));
      return { base, cache, root: boardArtRoot("https://example.test/", { HOME: base, XDG_CACHE_HOME: cache }) };
    },
  };
}

/** Spawn a real transaction contender that waits at callback admission. @param {string} rootPath */
export function spawnTransactionWorker(rootPath) {
  const child = fork(fileURLToPath(import.meta.url), ["--transaction-worker", rootPath], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const waitFor = (type, ms = 5000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`transaction worker timed out: ${type}`)), ms);
      const onExit = (code, signal) => {
        clearTimeout(timer);
        child.off("message", onMessage);
        reject(new Error(`transaction worker exited before ${type}: ${code ?? signal}`));
      };
      const onMessage = (message) => {
        if (message?.type === "failed") {
          clearTimeout(timer);
          child.off("message", onMessage);
          child.off("exit", onExit);
          reject(new Error(`transaction worker failed: ${message.message}`));
          return;
        }
        if (message?.type !== type) return;
        clearTimeout(timer);
        child.off("message", onMessage);
        child.off("exit", onExit);
        resolve(message);
      };
      child.on("message", onMessage);
      child.once("exit", onExit);
      child.once("error", reject);
    });
  const ready = waitFor("entered");
  void ready.catch(() => {});
  const finished = waitFor("finished");
  void finished.catch(() => {});
  return {
    child,
    ready,
    finished,
    continue() {
      child.send({ type: "continue" });
    },
    async reap() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", resolve);
        if (child.exitCode === null) child.kill("SIGTERM");
      });
    },
  };
}

/** Spawn a real transaction whose invocation-scoped hook pauses at one exact boundary.
 * @param {string} rootPath @param {{phase:string,boundary:string,target?:string,identity?:object,occurrence:number,throwCode?:string,action?:{type:string,target:string,bytesBase64:string}}} selector
 */
export function spawnBoundaryWorker(rootPath, selector) {
  const child = fork(fileURLToPath(import.meta.url), ["--boundary-worker", rootPath, JSON.stringify(selector)], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const waitFor = (type, ms = 5000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`boundary worker timed out: ${type}`)), ms);
      const onExit = (code, signal) => {
        clearTimeout(timer);
        child.off("message", onMessage);
        reject(new Error(`boundary worker exited before ${type}: ${code ?? signal}`));
      };
      const onMessage = (message) => {
        if (message?.type === "failed") {
          clearTimeout(timer);
          child.off("message", onMessage);
          child.off("exit", onExit);
          reject(new Error(`boundary worker failed: ${message.message}`));
          return;
        }
        if (message?.type !== type) return;
        clearTimeout(timer);
        child.off("message", onMessage);
        child.off("exit", onExit);
        resolve(message);
      };
      child.on("message", onMessage);
      child.once("exit", onExit);
      child.once("error", reject);
    });
  const ready = waitFor("ready");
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

if (process.argv[2] === "--transaction-worker" && process.send) {
  const { withBoardArtTransaction } = await import("../board-art-cache-transaction.mjs");
  const rootPath = process.argv[3];
  if (!rootPath) throw new Error("transaction worker requires a cache root");
  const root = { canonicalOrigin: "https://example.test", path: rootPath };
  try {
    await withBoardArtTransaction(root, async () => {
      process.send?.({ type: "entered" });
      await new Promise((resolve) => {
        process.on("message", (/** @type {any} */ message) => {
          if (message?.type === "continue") resolve(undefined);
        });
      });
    });
    process.send?.({ type: "finished" });
  } catch (error) {
    process.send?.({ type: "failed", message: String(error) });
    process.exitCode = 1;
  }
}

if (process.argv[2] === "--boundary-worker" && process.send) {
  const { withBoardArtTransaction } = await import("../board-art-cache-transaction.mjs");
  const rootPath = process.argv[3];
  const selector = JSON.parse(process.argv[4] ?? "null");
  if (!rootPath || !selector) throw new Error("boundary worker requires a root and selector");
  let occurrence = 0;
  const matches = (event) =>
    event.phase === selector.phase &&
    event.boundary === selector.boundary &&
    (selector.target === undefined || event.target === selector.target) &&
    (selector.identity === undefined || JSON.stringify(event.identity) === JSON.stringify(selector.identity)) &&
    ++occurrence === selector.occurrence;
  const waitAtBoundary = async (event) => {
    if (!matches(event)) return;
    process.send?.({ type: "ready", event });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("boundary continuation timed out")), 5000);
      const onMessage = (/** @type {any} */ message) => {
        if (message?.type !== "continue" || JSON.stringify(message.selector) !== JSON.stringify(selector)) return;
        clearTimeout(timer);
        process.off("message", onMessage);
        resolve(undefined);
      };
      process.on("message", onMessage);
    });
    if (selector.throwCode) throw Object.assign(new Error("injected boundary failure"), { code: selector.throwCode });
  };
  try {
    const callback =
      selector.action?.type === "replace"
        ? async (tx) => {
            const { replaceBoardArtFile } = await import("../board-art-cache-replace.mjs");
            return replaceBoardArtFile(tx, selector.action.target, Buffer.from(selector.action.bytesBase64, "base64"));
          }
        : () => "boundary-complete";
    const value = await withBoardArtTransaction({ canonicalOrigin: "https://example.test", path: rootPath }, callback, {
      testHooks: { onBoundary: waitAtBoundary },
    });
    process.send?.({ type: "finished", value });
  } catch (error) {
    process.send?.({ type: "failed", message: String(error) });
    process.exitCode = 1;
  }
}
