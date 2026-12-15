import { AsyncLocalStorage } from "node:async_hooks";
import { lstat, mkdir, readdir, rmdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import {
  acquireClaim,
  namespaceOf,
  readAnchor,
  readOwner,
  retireOwner,
  verifyClaim,
  verifyDirectory,
} from "./board-art-cache-claims.mjs";
import {
  cacheError,
  identityOf,
  openBoardArtParent,
  readBounded,
  removeDurably,
  sameIdentity,
  syncCacheDirectory,
} from "./board-art-cache-fs.mjs";
import { reconcileBoardArt } from "./board-art-cache-recovery.mjs";
import { errCode } from "./errors.mjs";

const contexts = new AsyncLocalStorage();
const queues = new Map();
const unconfirmedClaims = new Map();
const DEFAULT_TIMEOUT_MS = 3000;
const MAX_TIMEOUT_MS = 30_000;
const MAX_DISCOVERY = 4096;

/** @typedef {{timeoutMs?:number,testHooks?:{onBoundary?:(event:any)=>Promise<void>|void,probePid?:(pid:number)=>void,beforeRelease?:()=>Promise<void>|void}}} TransactionOptions */

/** Register transaction work synchronously and return its original promise. @param {any} tx @param {()=>Promise<any>} work */
function admit(tx, work) {
  if (!tx.active) return Promise.reject(cacheError("invalid-input", "transaction is closed"));
  const index = tx.operations.length;
  const promise = Promise.resolve().then(work);
  tx.operations.push({ index, promise });
  return promise;
}

/** Anchor the reconciled owner before retiring older claim lineage. @param {string} root @param {any} claim */
async function compactClaimHistory(root, claim) {
  const claimsRoot = `${root}/.cw-claims`;
  const owner = await verifyClaim(claim.path, claim);
  const prior = await readAnchor(claimsRoot);
  const sequence = (prior?.sequence ?? 0) + 1;
  if (!Number.isSafeInteger(sequence)) throw cacheError("storage", "transaction anchor sequence exhausted");
  const anchorName = `.cw-anchor-${String(sequence).padStart(20, "0")}`;
  const anchorPath = `${claimsRoot}/${anchorName}`;
  await mkdir(anchorPath, { mode: 0o700 });
  await mkdir(
    `${anchorPath}/.cw-anchor-record-${owner.pid}.${owner.token}.${owner.identity.dev}.${owner.identity.ino}`,
    {
      mode: 0o700,
    },
  );
  await syncCacheDirectory(anchorPath);
  await syncCacheDirectory(claimsRoot);
  const anchorIdentity = identityOf(await lstat(anchorPath, { bigint: true }));
  const observed = await readAnchor(claimsRoot);
  if (!observed || observed.path !== anchorPath || !sameIdentity(observed.owner.identity, claim.identity))
    throw cacheError("storage", "transaction anchor publication did not persist");
  const entries = await readdir(claimsRoot);
  if (entries.length > MAX_DISCOVERY) throw cacheError("storage", "transaction namespace exceeds scan bound");
  for (const name of entries) {
    if (name === namespaceOf(claim) || !/^\.cw-owner-\d+\.[a-f0-9]{32}$/.test(name)) continue;
    const path = `${claimsRoot}/${name}`;
    const old = await readOwner(path, identityOf(await lstat(path, { bigint: true })));
    if (!old.released) {
      let dead = false;
      try {
        process.kill(old.pid, 0);
      } catch (error) {
        dead = errCode(error) === "ESRCH";
      }
      if (!dead) continue;
      await verifyClaim(path, old);
    } else await syncCacheDirectory(path);
    const retiredPath = await retireOwner(claimsRoot, path, old);
    await finishRetiredOwner(claimsRoot, retiredPath);
  }
  for (const name of entries) {
    if (/^\.cw-retired-\d+\.[a-f0-9]{32}\.[0-9]{1,40}\.[0-9]{1,40}$/.test(name))
      await finishRetiredOwner(claimsRoot, `${claimsRoot}/${name}`);
  }
  for (const name of entries) {
    if (!/^\.cw-anchor-\d{20}$/.test(name) || name === anchorName) continue;
    const path = `${claimsRoot}/${name}`;
    const stat = await lstat(path, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || (Number(stat.mode) & 0o777) !== 0o700)
      throw cacheError("storage", "invalid retired anchor");
    for (const child of await readdir(path)) await rmdir(`${path}/${child}`);
    await rmdir(path);
  }
  await verifyDirectory(anchorPath, anchorIdentity);
  await syncCacheDirectory(claimsRoot);
}

/** @param {string} claimsRoot @param {string} retired */
async function finishRetiredOwner(claimsRoot, retired) {
  const name = retired.slice(retired.lastIndexOf("/") + 1);
  const match = /^\.cw-retired-(\d+)\.([a-f0-9]{32})\.([0-9]{1,40})\.([0-9]{1,40})$/.exec(name);
  if (!match) throw cacheError("storage", "malformed retired claim name");
  const identity = { dev: match[3], ino: match[4] };
  await verifyDirectory(retired, identity);
  for (const entry of await readdir(retired)) {
    const child = `${retired}/${entry}`;
    if (entry === ".cw-next") {
      const nextStat = await lstat(child, { bigint: true });
      if (!nextStat.isDirectory() || nextStat.isSymbolicLink() || (Number(nextStat.mode) & 0o777) !== 0o700)
        throw cacheError("storage", "invalid retired successor slot");
      for (const ref of await readdir(child)) {
        if (ref !== "claim") throw cacheError("storage", "unknown successor evidence during compaction");
        await removeReference(`${child}/${ref}`);
      }
      await rmdir(child);
      await syncCacheDirectory(retired);
    } else if (entry === ".cw-released" || /^\.cw-owner-\d+\.[a-f0-9]{32}$/.test(entry)) {
      const st = await lstat(child, { bigint: true });
      if (!st.isDirectory() || st.isSymbolicLink() || (Number(st.mode) & 0o777) !== 0o700)
        throw cacheError("storage", "invalid retired claim marker");
      await rmdir(child);
      await syncCacheDirectory(retired);
    } else throw cacheError("storage", "unknown claim evidence during compaction");
  }
  await rmdir(retired);
  await syncCacheDirectory(claimsRoot);
}

/** @param {string} path */
async function removeReference(path) {
  for (const entry of await readdir(path)) await rmdir(`${path}/${entry}`);
  await rmdir(path);
}

/** Run one nonrecursive transaction for a cache root. @param {import('./board-art-cache-root.mjs').BoardArtRoot} root @param {(tx:any)=>Promise<any>|any} callback @param {TransactionOptions} [options] */
export async function withBoardArtTransaction(root, callback, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (
    !root ||
    typeof callback !== "function" ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 0 ||
    timeoutMs > MAX_TIMEOUT_MS
  )
    throw cacheError("invalid-input", "invalid transaction arguments");
  if (contexts.getStore() === root.path) throw cacheError("invalid-input", "same-origin transaction recursion");
  const deadline = performance.now() + timeoutMs;
  const previous = queues.get(root.path) ?? Promise.resolve();
  let releaseQueue = () => {};
  /** @type {Promise<void>} */
  const turn = new Promise((resolve) => {
    releaseQueue = () => resolve(undefined);
  });
  const queued = previous.then(() => turn);
  queues.set(root.path, queued);
  try {
    let waitTimer = /** @type {NodeJS.Timeout|undefined} */ (undefined);
    const timeout = new Promise((_, reject) => {
      waitTimer = setTimeout(
        () => reject(cacheError("transaction-timeout", "transaction acquisition timed out")),
        timeoutMs,
      );
    });
    try {
      await Promise.race([previous, timeout]);
    } finally {
      clearTimeout(waitTimer);
    }
    if (performance.now() >= deadline) throw cacheError("transaction-timeout", "transaction acquisition timed out");
    const rootParent = await openBoardArtParent({ root, active: true }, "", { create: true, hooks: options.testHooks });
    if ("status" in rootParent) throw cacheError("storage", "cache root was not created");
    await rootParent.close();
    let claim = unconfirmedClaims.get(root.path);
    if (claim && !(await claim.verify())) {
      await claim.release();
      unconfirmedClaims.delete(root.path);
      claim = undefined;
    }
    if (!claim) {
      claim = await acquireClaim(root.path, {
        deadline,
        now: () => performance.now(),
        probe: /** @type {((pid:number)=>void)|undefined} */ (/** @type {any} */ (options.testHooks)?.probePid),
        testHooks: options.testHooks,
      });
    }
    /** @type {Array<()=>Promise<void>>} */
    const closes = [];
    /** @type {Array<{index:number,promise:Promise<any>}>} */
    const operations = [];
    /** @type {any} */
    const tx = {
      root,
      active: true,
      claim,
      testHooks: options.testHooks,
      operations,
      register: (/** @type {()=>Promise<void>} */ close) => closes.push(close),
      openParent: (relative = "") =>
        admit(tx, () => openBoardArtParent(tx, relative, { create: true, hooks: options.testHooks })),
      read: (/** @type {any} */ parent, /** @type {string} */ name, /** @type {number} */ limit) =>
        admit(tx, () => readBounded(parent, name, limit)),
      remove: (/** @type {any} */ parent, /** @type {string} */ name, /** @type {any} */ expected) =>
        admit(tx, () => removeDurably(parent, name, expected)),
      run: (/** @type {()=>Promise<any>} */ work) => admit(tx, work),
    };
    let callbackValue;
    let callbackError;
    let callbackFailed = false;
    try {
      await options.testHooks?.onBoundary?.({
        phase: "transaction",
        boundary: "before-reconciliation",
        target: root.path,
        identity: claim.identity,
        occurrence: 1,
      });
      await reconcileBoardArt(tx);
      await compactClaimHistory(root.path, claim);
      callbackValue = await contexts.run(root.path, () => callback(tx));
    } catch (error) {
      callbackFailed = true;
      callbackError = error;
    }
    tx.active = false;
    const settled = await Promise.all(
      tx.operations.map(async (/** @type {{promise:Promise<any>}} */ { promise }) => {
        try {
          await promise;
          return { ok: true };
        } catch (error) {
          return { ok: false, error };
        }
      }),
    );
    const operationFailure = settled.find((result) => !result.ok);
    const primary = callbackFailed ? callbackError : operationFailure?.error;
    const failures = [];
    for (const close of closes) {
      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      await claim.release();
      unconfirmedClaims.delete(root.path);
    } catch (error) {
      failures.push(error);
      unconfirmedClaims.set(root.path, claim);
    }
    if (failures.length) {
      const cause =
        failures.length === 1 ? failures[0] : new AggregateError(failures, "transaction finalization failed");
      const finalizationError = cacheError("storage", "transaction finalization failed", cause);
      finalizationError.cause = cause;
      if (callbackFailed || operationFailure) {
        const combined = cacheError("storage", "transaction callback and finalization failed", finalizationError);
        combined.callbackError = primary;
        combined.finalizationError = finalizationError;
        throw combined;
      }
      throw finalizationError;
    }
    if (callbackFailed || operationFailure) throw primary;
    return callbackValue;
  } finally {
    releaseQueue?.();
    void queued.then(() => {
      if (queues.get(root.path) === queued) queues.delete(root.path);
    });
  }
}

/** Admit a filesystem operation into an active transaction. @param {any} tx @param {()=>Promise<any>} work */
export function registerBoardArtOperation(tx, work) {
  return admit(tx, work);
}
