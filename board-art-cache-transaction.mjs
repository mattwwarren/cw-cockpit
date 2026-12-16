import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, rename, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { types } from "node:util";
import {
  acquireClaim,
  checkAcquisitionDeadline,
  confirmRelease,
  existingDirectory,
  readAnchor,
  readAnchorRecord,
  releaseClaim,
  retiredOwnerPath,
  retireOwner,
  verifyClaim,
  verifyDirectory,
} from "./board-art-cache-claims.mjs";
import {
  cacheBoundary,
  cacheError,
  directoryNames,
  openBoardArtParent,
  openCacheParent,
  readBounded,
  removeAnchorDirectory,
  removeDurably,
  sameIdentity,
  storageError,
  syncCacheDirectory,
  verifyParentPath,
} from "./board-art-cache-fs.mjs";
import { discoverEvidence } from "./board-art-cache-intent.mjs";
import { discardDeadClaimStages, finishRetiredOwner, reconcileBoardArt } from "./board-art-cache-recovery.mjs";
import {
  createIdentityMarker,
  decodeStageIdentities,
  encodeStageIdentities,
  optionalDirectory,
  RETIRED_CLAIM_PROOF,
} from "./board-art-cache-root.mjs";
import { errCode } from "./errors.mjs";

/** @type {AsyncLocalStorage<Set<string>>} */
const contexts = new AsyncLocalStorage();
const queues = new Map();
const unconfirmedClaims = new Map();
/** @type {Map<string, Set<(hooks:TransactionOptions['testHooks'])=>Promise<void>>>} */
const pendingPins = new Map();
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

/** Reserve the mutation slot before registering work. @param {any} tx @param {(index:number)=>Promise<any>} work */
function admitMutation(tx, work) {
  if (!tx.active || tx.mutating || tx.mutationUncertain)
    return admit(tx, () =>
      Promise.reject(cacheError("invalid-input", "cache mutation is unavailable in this transaction")),
    );
  tx.mutating = true;
  return admit(tx, async (index) => {
    try {
      return await work(index);
    } finally {
      tx.mutating = false;
    }
  });
}
/** Anchor the reconciled owner before retiring older claim lineage. @param {import("./board-art-cache-fs.mjs").ParentHandle} origin @param {any} claim @param {TransactionOptions['testHooks']} hooks @param {()=>void} checkDeadline */
async function compactClaimHistory(origin, claim, hooks, checkDeadline) {
  await verifyParentPath(origin);
  const claimsRoot = `${origin.path}/.cw-claims`;
  const requireNoEvidence = async () => {
    if (await discoverEvidence(origin, checkDeadline)) throw cacheError("storage", "replacement evidence reappeared");
  };
  const owner = await verifyClaim(claim.path, claim);
  const prior = await readAnchor(claimsRoot);
  const sequence = (prior?.sequence ?? 0) + 1;
  if (!Number.isSafeInteger(sequence)) throw cacheError("storage", "transaction anchor sequence exhausted");
  const anchorName = `.cw-anchor-${String(sequence).padStart(20, "0")}`;
  const anchorPath = `${claimsRoot}/${anchorName}`;
  const stage = `${claimsRoot}/.cw-staged-anchor.${owner.pid}.${owner.token}`;
  await mkdir(stage, { mode: 0o700 });
  const anchorIdentity = await existingDirectory(stage);
  await mkdir(`${stage}/.cw-anchor-record-${owner.pid}.${owner.token}.${owner.identity.dev}.${owner.identity.ino}`, {
    mode: 0o700,
  });
  await syncCacheDirectory(stage, anchorIdentity);
  await cacheBoundary(hooks, "anchor-publication", "before-rename", stage, anchorIdentity);
  await requireNoEvidence();
  await verifyDirectory(stage, anchorIdentity);
  await rename(stage, anchorPath);
  await syncCacheDirectory(claimsRoot);
  await verifyDirectory(anchorPath, anchorIdentity);
  const observed = await readAnchor(claimsRoot);
  if (!observed || observed.path !== anchorPath || !sameIdentity(observed.owner.identity, claim.identity))
    throw cacheError("storage", "transaction anchor publication did not persist");

  // A dead stage retains creation identities for its unpublished owner through retirement.
  await discardDeadClaimStages(claimsRoot, await directoryNames(claimsRoot, MAX_DISCOVERY), hooks);
  const names = await directoryNames(claimsRoot, MAX_DISCOVERY);
  await retireAnchors(claimsRoot, names, anchorName, requireNoEvidence, hooks);
  const records = names.filter((name) => name.startsWith(RETIRED_CLAIM_PROOF));
  const ownerName = (/** @type {string} */ name) =>
    `.cw-owner-${name.slice(RETIRED_CLAIM_PROOF.length).split(".", 2).join(".")}`;
  const checkpointed = new Set(records.map(ownerName));
  if (records.length !== checkpointed.size) throw cacheError("storage", "duplicate claim retirement records");
  for (const name of records) await finishRetiredOwner(claimsRoot, join(claimsRoot, name), requireNoEvidence, hooks);
  // The new anchor excludes previous owners before any in-place removal.
  for (const name of names) {
    const match = /^\.cw-owner-(\d+)\.([a-f0-9]{32})$/.exec(name);
    const path = join(claimsRoot, name);
    if (!match || path === claim.path || checkpointed.has(name)) continue;
    if (!(await optionalDirectory(join(path, ".cw-released")))) continue;
    const old = { path, pid: Number(match[1]), token: match[2], identity: await existingDirectory(path) };
    if (!(await confirmRelease(old))) continue;
    const stage = `${claimsRoot}/.cw-staged-anchor.${old.pid}.${old.token}`;
    const identity = await optionalDirectory(stage);
    if (identity) await removeAnchorDirectory(claimsRoot, stage, identity);
    const proof = await retireOwner(claimsRoot, path, old, hooks);
    await finishRetiredOwner(claimsRoot, proof, requireNoEvidence, hooks);
  }
  await requireNoEvidence();
}
/** @param {string} claimsRoot @param {string[]} names @param {string} newest @param {()=>Promise<void>} requireNoEvidence @param {TransactionOptions['testHooks']} hooks */
async function retireAnchors(claimsRoot, names, newest, requireNoEvidence, hooks) {
  const prefix = ".cw-retired-anchor.";
  const fields = /^(\d{20})\.(\d+)\.(\d+)\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{22})$/;
  const resumed = new Set();
  const parent = await existingDirectory(claimsRoot);
  const finish = async (/** @type {string} */ proof) => {
    const encodedName = basename(proof).slice(prefix.length);
    const match = fields.exec(encodedName);
    if (match?.[0] !== encodedName) throw cacheError("storage", "unbound anchor retirement destination");
    const [, sequence, dev, ino, encoded, record] = match;
    const [identity] = decodeStageIdentities(encoded);
    const path = join(claimsRoot, `.cw-anchor-${sequence}`);
    if (await optionalDirectory(join(claimsRoot, `${prefix}${sequence}.${dev}.${ino}`)))
      throw cacheError("storage", "anchor retirement destination is occupied");
    await syncCacheDirectory(claimsRoot, parent);
    await verifyDirectory(proof, identity);
    await directoryNames(proof, 0);
    if (await optionalDirectory(path, { dev, ino }))
      await removeAnchorDirectory(claimsRoot, path, { dev, ino }, decodeStageIdentities(record)[0]);
    await verifyDirectory(proof, identity);
    await rmdir(proof);
    await syncCacheDirectory(claimsRoot, parent);
    resumed.add(basename(path));
  };
  for (const name of names.filter((name) => name.startsWith(prefix))) await finish(join(claimsRoot, name));
  for (const name of names) {
    if (!/^\.cw-anchor-\d{20}$/.test(name) || name === newest || resumed.has(name)) continue;
    const path = join(claimsRoot, name);
    const identity = await existingDirectory(path);
    const { recordIdentity } = await readAnchorRecord(path, identity, name);
    const retired = `${prefix}${name.slice(".cw-anchor-".length)}.${identity.dev}.${identity.ino}`;
    const proof = await createIdentityMarker(
      claimsRoot,
      parent,
      `${retired}.`,
      `.${encodeStageIdentities([recordIdentity])}`,
    );
    await syncCacheDirectory(claimsRoot, parent);
    await cacheBoundary(hooks, "anchor-retirement", "after-checkpoint", proof, identity);
    await requireNoEvidence();
    await finish(proof);
  }
}
/** Preserve the exact retired release until its live owner finishes confirming it. @param {Parameters<typeof releaseClaim>[0]} claim @param {TransactionOptions['testHooks']} hooks */
async function finalizeClaim(claim, hooks) {
  const claimsRoot = dirname(claim.path);
  const parentIdentity = await existingDirectory(claimsRoot);
  await verifyClaim(claim.path, claim);
  const pin = join(claim.path, ".cw-finalizing");
  await mkdir(pin, { mode: 0o700 });
  const identity = await existingDirectory(pin);
  const pins = pendingPins.get(claimsRoot) ?? new Set();
  const unpinClaim = async (/** @type {TransactionOptions['testHooks']} */ retryHooks) => {
    const unpin = async (/** @type {string} */ path) => {
      const marker = join(path, ".cw-finalizing");
      await cacheBoundary(retryHooks, "claim-finalization", "before-unpin", marker, identity);
      await verifyDirectory(claimsRoot, parentIdentity);
      await verifyDirectory(path, claim.identity);
      if (await optionalDirectory(marker, identity)) await rmdir(marker);
      await syncCacheDirectory(path, claim.identity);
    };
    try {
      await unpin(claim.path);
    } catch (error) {
      if (errCode(error) !== "ENOENT") throw error;
      const retired = retiredOwnerPath(claimsRoot, claim);
      try {
        await unpin(retired);
      } catch (failure) {
        if (errCode(failure) !== "ENOENT") throw failure;
        await syncCacheDirectory(claimsRoot, parentIdentity);
        if (await optionalDirectory(retired, claim.identity)) throw failure;
      }
    }
    pins.delete(unpinClaim);
    if (!pins.size) pendingPins.delete(claimsRoot);
  };
  pins.add(unpinClaim);
  pendingPins.set(claimsRoot, pins);
  await releaseClaim(claim, hooks, parentIdentity);
}
/** @param {string} claimsRoot @param {TransactionOptions['testHooks']} hooks */
async function retryReleasePins(claimsRoot, hooks) {
  for (const unpin of pendingPins.get(claimsRoot) ?? []) await unpin(hooks).catch(() => {});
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
    const origin = await openCacheParent(root, "", { create: true, hooks: options.testHooks });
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
      try {
        await checkRoot();
        await finalizeClaim(claim, options.testHooks);
        unconfirmedClaims.delete(root.path);
      } finally {
        // Pin retirement can race with a successor and has its own retry proof.
        await retryReleasePins(dirname(claim.path), options.testHooks);
      }
    };
    let claim;
    try {
      await retryReleasePins(join(root.path, ".cw-claims"), options.testHooks);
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
      checkDeadline: () => checkAcquisitionDeadline(deadline),
      operations: [],
      closes,
      admit: (/** @type {(index:number)=>Promise<any>} */ work) => admit(tx, work),
      mutate: (/** @type {(index:number)=>Promise<any>} */ work) => admitMutation(tx, work),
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
      try {
        await compactClaimHistory(origin, claim, options.testHooks, tx.checkDeadline);
      } catch (error) {
        throw storageError(error, "transaction compaction failed");
      }
      await checkRoot();
      checkAcquisitionDeadline(deadline);
      const result = await contexts.run(new Set([...(contexts.getStore() ?? []), root.path]), async () => {
        try {
          const value = callback(tx);
          if (types.isPromise(value)) return { value: await value };
          const thenKey = "then";
          const then = value?.[thenKey];
          if (typeof then !== "function") return { value };
          // Read then once for synchronous returns and let await invoke it with the original receiver.
          /** @param {(value: unknown) => void} resolve @param {(error: unknown) => void} reject */
          const invoke = (resolve, reject) => Reflect.apply(then, value, [resolve, reject]);
          return { value: await { [thenKey]: invoke } };
        } finally {
          tx.active = false;
        }
      });
      callbackValue = result.value;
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
