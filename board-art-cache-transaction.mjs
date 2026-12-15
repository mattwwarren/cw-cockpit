import { AsyncLocalStorage } from "node:async_hooks";
import { lstat, mkdir, rename, rmdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import {
  acquireClaim,
  checkAcquisitionDeadline,
  confirmRelease,
  readAnchor,
  readAnchorRecord,
  releaseClaim,
  retireOwner,
  verifyClaim,
  verifyDirectory,
} from "./board-art-cache-claims.mjs";
import {
  cacheBoundary,
  cacheError,
  directoryNames,
  identityOf,
  openBoardArtParent,
  openCacheParent,
  readBounded,
  removeDurably,
  sameIdentity,
  storageError,
  syncCacheDirectory,
  verifyParentPath,
} from "./board-art-cache-fs.mjs";
import { reconcileBoardArt } from "./board-art-cache-recovery.mjs";
import { errCode } from "./errors.mjs";

/** @type {AsyncLocalStorage<Set<string>>} */
const contexts = new AsyncLocalStorage();
const queues = new Map();
const unconfirmedClaims = new Map();
const DEFAULT_TIMEOUT_MS = 3000;
const MAX_TIMEOUT_MS = 30_000;
const MAX_DISCOVERY = 4096;

/** @typedef {{timeoutMs?:number,testHooks?:import("./board-art-cache-fs.mjs").Hooks}} TransactionOptions */

/** Register work synchronously and observe rejections through drain. @param {any} tx @param {(index:number)=>Promise<any>} work */
function admit(tx, work) {
  if (!tx.active) return Promise.reject(cacheError("invalid-input", "transaction is closed"));
  const index = tx.operations.length;
  const promise = Promise.resolve().then(() => work(index));
  tx.operations.push(
    promise.then(
      () => ({ ok: true }),
      (error) => ({ ok: false, error }),
    ),
  );
  return promise;
}

/** Anchor the reconciled owner before retiring older claim lineage. @param {import("./board-art-cache-fs.mjs").ParentHandle} origin @param {any} claim @param {TransactionOptions['testHooks']} hooks */
async function compactClaimHistory(origin, claim, hooks) {
  await verifyParentPath(origin);
  const claimsRoot = `${origin.path}/.cw-claims`;
  const owner = await verifyClaim(claim.path, claim);
  const prior = await readAnchor(claimsRoot);
  const sequence = (prior?.sequence ?? 0) + 1;
  if (!Number.isSafeInteger(sequence)) throw cacheError("storage", "transaction anchor sequence exhausted");
  const anchorName = `.cw-anchor-${String(sequence).padStart(20, "0")}`;
  const anchorPath = `${claimsRoot}/${anchorName}`;
  const stage = `${claimsRoot}/.cw-staged-anchor.${owner.pid}.${owner.token}`;
  await mkdir(stage, { mode: 0o700 });
  const anchorIdentity = identityOf(await lstat(stage, { bigint: true }));
  await mkdir(`${stage}/.cw-anchor-record-${owner.pid}.${owner.token}.${owner.identity.dev}.${owner.identity.ino}`, {
    mode: 0o700,
  });
  await syncCacheDirectory(stage, anchorIdentity);
  await cacheBoundary(hooks, "anchor-publication", "before-rename", stage, anchorIdentity);
  await verifyParentPath(origin);
  await verifyDirectory(stage, anchorIdentity);
  await rename(stage, anchorPath);
  await syncCacheDirectory(claimsRoot);
  await verifyDirectory(anchorPath, anchorIdentity);
  const observed = await readAnchor(claimsRoot);
  if (!observed || observed.path !== anchorPath || !sameIdentity(observed.owner.identity, claim.identity))
    throw cacheError("storage", "transaction anchor publication did not persist");

  const names = await directoryNames(claimsRoot, MAX_DISCOVERY);
  for (const name of names) {
    if (!/^\.cw-anchor-\d{20}$/.test(name) || name === anchorName) continue;
    const path = `${claimsRoot}/${name}`;
    const identity = identityOf(await lstat(path, { bigint: true }));
    await readAnchorRecord(path, identity, name);
    const retired = `${claimsRoot}/.cw-retired-anchor.${name.slice(".cw-anchor-".length)}.${identity.dev}.${identity.ino}`;
    await rename(path, retired);
    await cacheBoundary(hooks, "anchor-retirement", "after-rename", retired, identity);
    await verifyParentPath(origin);
    await syncCacheDirectory(claimsRoot);
    await finishRetiredAnchor(claimsRoot, retired, identity);
  }
  for (const name of names) {
    const match = /^\.cw-retired-anchor\.\d{20}\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})$/.exec(name);
    if (match) await finishRetiredAnchor(claimsRoot, `${claimsRoot}/${name}`, { dev: match[1], ino: match[2] });
  }
  for (const old of claim.lineage) {
    const stage = `${claimsRoot}/.cw-staged-anchor.${old.pid}.${old.token}`;
    try {
      const identity = identityOf(await lstat(stage, { bigint: true }));
      await finishRetiredAnchor(claimsRoot, stage, identity);
    } catch (error) {
      if (errCode(error) !== "ENOENT") throw error;
    }
    await finishRetiredOwner(claimsRoot, await retireOwner(claimsRoot, old.path, old));
  }
  // A crash after publishing the new anchor can leave ancestors outside the
  // current traversal. Verified releases can be compacted after recovery too.
  for (const name of names) {
    const path = `${claimsRoot}/${name}`;
    if (/^\.cw-retired-\d+\.[a-f0-9]{32}\.[0-9]{1,40}\.[0-9]{1,40}$/.test(name))
      await finishRetiredOwner(claimsRoot, path);
    const match = /^\.cw-owner-(\d+)\.([a-f0-9]{32})$/.exec(name);
    if (!match || path === claim.path || claim.lineage.some((/** @type {any} */ old) => old.path === path)) continue;
    try {
      await lstat(`${path}/.cw-released`);
    } catch (error) {
      if (errCode(error) === "ENOENT") continue;
      throw error;
    }
    const old = {
      path,
      pid: Number(match[1]),
      token: match[2],
      identity: identityOf(await lstat(path, { bigint: true })),
    };
    if (await confirmRelease(old)) await finishRetiredOwner(claimsRoot, await retireOwner(claimsRoot, path, old));
  }
}

/** @param {string} claimsRoot @param {string} path @param {import('./board-art-cache-fs.mjs').Identity} identity */
async function finishRetiredAnchor(claimsRoot, path, identity) {
  await syncCacheDirectory(claimsRoot);
  await verifyDirectory(path, identity);
  for (const entry of await directoryNames(path, 1)) {
    if (!/^\.cw-anchor-record-\d+\.[a-f0-9]{32}\.[0-9]{1,40}\.[0-9]{1,40}$/.test(entry))
      throw cacheError("storage", "invalid anchor retirement entry");
    const child = `${path}/${entry}`;
    await verifyDirectory(child, identityOf(await lstat(child, { bigint: true })));
    await rmdir(child);
  }
  await syncCacheDirectory(path, identity);
  await rmdir(path);
  await syncCacheDirectory(claimsRoot);
}

/** @param {string} claimsRoot @param {string} retired */
async function finishRetiredOwner(claimsRoot, retired) {
  const name = retired.slice(retired.lastIndexOf("/") + 1);
  const match = /^\.cw-retired-(\d+)\.([a-f0-9]{32})\.([0-9]{1,40})\.([0-9]{1,40})$/.exec(name);
  if (!match) throw cacheError("storage", "malformed retired claim name");
  const identity = { dev: match[3], ino: match[4] };
  await syncCacheDirectory(claimsRoot);
  await verifyDirectory(retired, identity);
  for (const entry of await directoryNames(retired, 3)) {
    const child = `${retired}/${entry}`;
    if (entry === ".cw-next") {
      const nextStat = await lstat(child, { bigint: true });
      if (!nextStat.isDirectory() || nextStat.isSymbolicLink() || (Number(nextStat.mode) & 0o777) !== 0o700)
        throw cacheError("storage", "invalid retired successor slot");
      for (const ref of await directoryNames(child, 1)) {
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
  for (const entry of await directoryNames(path, 2)) {
    if (!/^\.cw-(?:from|ref)-\d+\.[a-f0-9]{32}\.[0-9]{1,40}\.[0-9]{1,40}$/.test(entry))
      throw cacheError("storage", "invalid retired successor marker");
    const marker = `${path}/${entry}`;
    await verifyDirectory(marker, identityOf(await lstat(marker, { bigint: true })));
    await rmdir(marker);
  }
  await rmdir(path);
}

/** Run one nonrecursive transaction for a cache root. @param {import('./board-art-cache-root.mjs').BoardArtRoot} root @param {(tx:any)=>Promise<any>|any} callback @param {TransactionOptions} [options] */
export async function withBoardArtTransaction(root, callback, options = {}) {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (
    !root ||
    !options ||
    typeof root.path !== "string" ||
    typeof callback !== "function" ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 0 ||
    timeoutMs > MAX_TIMEOUT_MS
  )
    throw cacheError("invalid-input", "invalid transaction arguments");
  if (contexts.getStore()?.has(root.path)) throw cacheError("invalid-input", "same-origin transaction recursion");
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
    checkAcquisitionDeadline(deadline);
    const origin = await openCacheParent(root, "", { create: true });
    if ("status" in origin) throw cacheError("storage", "cache root was not created");
    const rootIdentity = origin.identity;
    const checkRoot = () => verifyParentPath(origin);
    const proof = unconfirmedClaims.get(root.path);
    const local = proof && sameIdentity(rootIdentity, proof.rootIdentity) ? proof.claim : undefined;
    if (proof && !local) {
      await origin.close();
      throw cacheError("storage", "transaction origin changed since failed release");
    }
    /** @param {Parameters<typeof releaseClaim>[0]} claim */
    const settle = async (claim) => {
      unconfirmedClaims.set(root.path, { rootIdentity, claim });
      await checkRoot();
      await releaseClaim(claim, options.testHooks);
      unconfirmedClaims.delete(root.path);
    };
    let claim;
    try {
      claim = await acquireClaim(root.path, { deadline, testHooks: options.testHooks, local, checkRoot, settle });
    } catch (error) {
      await origin.close();
      throw storageError(error, "transaction acquisition failed");
    }
    origin._hooks = options.testHooks;
    /** @type {Array<undefined|(()=>Promise<void>)>} */
    const closes = [];
    /** @type {any} */
    const tx = {
      root,
      rootIdentity,
      origin,
      active: true,
      claim,
      testHooks: options.testHooks,
      operations: [],
      closes,
      admit: (/** @type {(index:number)=>Promise<any>} */ work) => admit(tx, work),
      openParent: (/** @type {string} */ relative = "") => openBoardArtParent(tx, relative),
      read: readBounded,
      remove: removeDurably,
      run: (/** @type {()=>Promise<any>} */ work) => admit(tx, work),
    };
    let callbackValue;
    let callbackError;
    let callbackFailed = false;
    try {
      checkAcquisitionDeadline(deadline);
      // A successor link is published only after the exact predecessor was
      // authorized. Finish release under this claim if the prior owner or a
      // previous successor stopped before it could make that proof durable.
      for (const predecessor of claim.lineage) {
        if (!(await confirmRelease(predecessor))) await releaseClaim(predecessor);
      }
      await cacheBoundary(options.testHooks, "transaction", "before-reconciliation", root.path, claim.identity);
      await reconcileBoardArt(tx);
      checkAcquisitionDeadline(deadline);
      await compactClaimHistory(origin, claim, options.testHooks);
      await checkRoot();
      checkAcquisitionDeadline(deadline);
      callbackValue = await contexts.run(new Set([...(contexts.getStore() ?? []), root.path]), () => callback(tx));
    } catch (error) {
      callbackFailed = true;
      callbackError = error;
    }
    tx.active = false;
    const settled = await Promise.all(/** @type {Promise<{ok:boolean,error?:unknown}>[]} */ (tx.operations));
    const operationFailure = settled.find((result) => !result.ok);
    const primary = callbackFailed ? callbackError : operationFailure?.error;
    const failures = [];
    for (const close of closes) {
      try {
        await close?.();
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      await origin.close();
    } catch (error) {
      failures.push(error);
    }
    try {
      await settle(claim);
    } catch (error) {
      failures.push(error);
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
