import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  cacheBoundary,
  cacheError,
  directoryNames,
  identityOf,
  sameIdentity,
  storageError,
  syncCacheDirectory,
} from "./board-art-cache-fs.mjs";
import {
  claimFields,
  encodeStageIdentities,
  existingDirectory,
  moveVerifiedDirectory,
  optionalDirectory,
  RETIRED_CLAIM_PROOF,
  RETIRED_CLAIM_RECORD,
  readAnchorRecord,
  readRetirementMarkers,
  readSuccessor,
  verifyClaim,
  verifyDirectory,
  verifyDirectoryChain,
} from "./board-art-cache-root.mjs";
import { errCode } from "./errors.mjs";

export { existingDirectory, readAnchorRecord, verifyClaim, verifyDirectory };

const MAX_DISCOVERY = 4096;
/** @type {Map<string,{stage:string,ownerPath:string,entries:Map<string,Identity>,checkpoints:Set<string>}>} */
const pendingStages = new Map();
const token = () => randomBytes(16).toString("hex");
const delay = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function ensureDirectory(/** @type {string} */ path) {
  const parent = dirname(path);
  const identity = await existingDirectory(parent);
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (errCode(error) !== "EEXIST") throw error;
  }
  await syncCacheDirectory(parent, identity);
  return existingDirectory(path);
}
export async function readAnchor(/** @type {string} */ claimsRoot) {
  let name = await newestAnchorName(claimsRoot);
  for (let attempt = 0; name && attempt < 8; attempt++) {
    try {
      return await loadAnchor(claimsRoot, name);
    } catch (error) {
      const latest = await newestAnchorName(claimsRoot);
      if (!latest || latest <= name) throw error;
      name = latest;
    }
  }
  if (name) throw cacheError("storage", "transaction anchor changed repeatedly");
  return null;
}

/** @param {string} claimsRoot */
async function newestAnchorName(claimsRoot) {
  const names = (await directoryNames(claimsRoot, MAX_DISCOVERY)).filter((name) => name.startsWith(".cw-anchor-"));
  if (names.some((name) => !/^\.cw-anchor-\d{20}$/.test(name)))
    throw cacheError("storage", "malformed transaction anchor name");
  return names.sort().at(-1);
}

/** @param {string} claimsRoot @param {string} name */
async function loadAnchor(claimsRoot, name) {
  const path = join(claimsRoot, name);
  const identity = identityOf(await lstat(path, { bigint: true }));
  const { owner, sequence } = await readAnchorRecord(path, identity, name);
  const ownerPath = join(claimsRoot, `.cw-owner-${owner.pid}.${owner.token}`);
  const observed = await verifyClaim(ownerPath, owner);
  return { path, identity, sequence, owner: { ...observed, path: ownerPath } };
}

async function anchorMoved(/** @type {string} */ claimsRoot, /** @type {any} */ anchor) {
  const latest = await readAnchor(claimsRoot);
  if (!anchor) return Boolean(latest);
  return !latest || latest.path !== anchor.path || !sameIdentity(latest.identity, anchor.identity);
}
/** @typedef {import('./board-art-cache-fs.mjs').Identity} Identity */
/** @typedef {import('./board-art-cache-fs.mjs').Hooks} Hooks */
/** @typedef {{path:string,pid:number,token:string,identity:Identity}} ClaimOwner */

/** @param {ClaimOwner} owner @param {Hooks} [hooks] */
export async function confirmRelease(owner, hooks) {
  const observed = await verifyClaim(owner.path, owner);
  if (!observed.releaseIdentity) return false;
  await cacheBoundary(hooks, "release-confirmation", "before-sync", owner.path, owner.identity);
  await syncCacheDirectory(owner.path, owner.identity);
  const after = await verifyClaim(owner.path, owner);
  if (!sameIdentity(observed.releaseIdentity, after.releaseIdentity))
    throw cacheError("storage", "transaction release proof changed during sync");
  return true;
}

/** @param {ClaimOwner} owner @param {Hooks} [hooks] @param {Identity} [pinnedParent] */
export async function releaseClaim(owner, hooks, pinnedParent) {
  await hooks?.beforeRelease?.();
  const observed = await verifyClaim(owner.path, owner);
  if (!observed.releaseIdentity) {
    try {
      await mkdir(join(owner.path, ".cw-released"), { mode: 0o700 });
    } catch (error) {
      if (errCode(error) !== "EEXIST") throw error;
    }
  }
  await cacheBoundary(hooks, "claim-release", "before-sync", owner.path, owner.identity);
  /** @type {Identity|null} */
  let releaseIdentity = null;
  try {
    releaseIdentity = (await verifyClaim(owner.path, owner)).releaseIdentity;
    if (!releaseIdentity) throw cacheError("storage", "transaction release proof is missing");
    await syncCacheDirectory(owner.path, owner.identity);
    const after = await verifyClaim(owner.path, owner, () =>
      cacheBoundary(hooks, "claim-release", "post-sync-read", owner.path, owner.identity),
    );
    if (sameIdentity(releaseIdentity, after.releaseIdentity)) return;
    throw cacheError("storage", "transaction release proof changed during sync");
  } catch (error) {
    if (!pinnedParent || errCode(error) !== "ENOENT") throw error;
    const claimsRoot = dirname(owner.path);
    await syncCacheDirectory(claimsRoot, pinnedParent);
    const retired = { ...owner, path: retiredOwnerPath(claimsRoot, owner) };
    if (
      !(await confirmRelease(retired)) ||
      (releaseIdentity && !sameIdentity(releaseIdentity, (await verifyClaim(retired.path, retired)).releaseIdentity))
    )
      throw cacheError("storage", "retired transaction release proof changed");
    await verifyDirectory(claimsRoot, pinnedParent);
  }
}

/** @param {ClaimOwner} owner @param {Hooks} [hooks] */
async function mayFollow(owner, hooks) {
  let confirmationFailure;
  try {
    if (await confirmRelease(owner, hooks)) return "release";
  } catch (error) {
    confirmationFailure = error;
  }
  await cacheBoundary(hooks, "claim-probe", "before", owner.path, owner.identity);
  const dead = pidDead(owner.pid, hooks?.probePid);
  await cacheBoundary(hooks, "claim-probe", "after", owner.path, owner.identity);
  await verifyClaim(owner.path, owner);
  if (dead) return "dead";
  if (confirmationFailure) throw confirmationFailure;
  return (await confirmRelease(owner, hooks)) ? "release" : null;
}

/** @param {number} pid @param {(pid:number)=>void} [probe] */
export function pidDead(pid, probe) {
  try {
    if (probe) probe(pid);
    else process.kill(pid, 0);
    return false;
  } catch (error) {
    return errCode(error) === "ESRCH";
  }
}

/** @param {number} deadline */
export function checkAcquisitionDeadline(deadline) {
  if (performance.now() >= deadline) throw cacheError("transaction-timeout", "transaction acquisition timed out");
}

/** @param {string} root @param {{deadline:number,testHooks?:Hooks,local?:ClaimOwner,checkRoot:()=>Promise<void>,settle:(claim:ClaimOwner)=>Promise<void>}} options */
export async function acquireClaim(root, { deadline, testHooks, local, checkRoot, settle }) {
  const claimsRoot = join(root, ".cw-claims");
  await checkRoot();
  const claimsIdentity = await ensureDirectory(claimsRoot);
  await discardStagedClaim(claimsRoot, testHooks);
  const genesis = join(claimsRoot, ".cw-genesis");
  await ensureDirectory(genesis);
  const genesisNext = join(genesis, ".cw-next");
  await ensureDirectory(genesisNext);
  for (;;) {
    checkAcquisitionDeadline(deadline);
    const anchor = await readAnchor(claimsRoot);
    let predecessor = anchor?.owner ?? null;
    /** @type {ClaimOwner[]} */
    const lineage = [];
    let installed;
    try {
      let slot = predecessor ? join(predecessor.path, ".cw-next") : genesisNext;
      let slotIdentity = await existingDirectory(slot);
      for (;;) {
        checkAcquisitionDeadline(deadline);
        const successor = await readSuccessor(slot, claimsRoot, predecessor);
        if (!successor) break;
        if (lineage.length >= MAX_DISCOVERY) throw cacheError("storage", "transaction lineage exceeds scan bound");
        await syncCacheDirectory(slot, slotIdentity);
        if (predecessor) lineage.push(predecessor);
        predecessor = successor;
        slot = join(predecessor.path, ".cw-next");
        slotIdentity = await existingDirectory(slot);
      }
      if (await anchorMoved(claimsRoot, anchor)) continue;
      const localMatch =
        local &&
        predecessor &&
        local.pid === predecessor.pid &&
        local.token === predecessor.token &&
        sameIdentity(local.identity, predecessor.identity);
      const authority = predecessor && !localMatch ? await mayFollow(predecessor, testHooks) : "local-or-genesis";
      if (authority) {
        if (predecessor) lineage.push(predecessor);
        const stage = await stageClaim(claimsRoot, claimsIdentity, predecessor, testHooks);
        try {
          await cacheBoundary(testHooks, "successor-publication", "before-install", slot, slotIdentity);
          await checkRoot();
          await verifyDirectory(claimsRoot, claimsIdentity);
          if (await anchorMoved(claimsRoot, anchor)) continue;
          if (predecessor) {
            await verifyClaim(predecessor.path, predecessor);
            if (authority === "release" && !(await confirmRelease(predecessor)))
              throw cacheError("storage", "predecessor release disappeared before publication");
          }
          await verifyDirectory(slot, slotIdentity);
          await verifyDirectory(stage.ref, stage.refIdentity);
          if (await readSuccessor(slot, claimsRoot, predecessor)) continue;
          checkAcquisitionDeadline(deadline);
          try {
            await rename(stage.ref, join(slot, "claim"));
          } catch (error) {
            if (errCode(error) === "EEXIST" || errCode(error) === "ENOTEMPTY") continue;
            throw error;
          }
          installed = stage.owner;
          for (const path of stage.entries.keys()) {
            if (path !== claimsRoot && path !== stage.path && !stage.checkpoints.has(path)) stage.entries.delete(path);
          }
          await cacheBoundary(testHooks, "successor-publication", "before-sync", slot, slotIdentity);
          await syncCacheDirectory(slot, slotIdentity);
          await syncCacheDirectory(stage.path, stage.identity);
          await cacheBoundary(testHooks, "successor-publication", "after-sync", slot, slotIdentity);
          await verifyDirectory(slot, slotIdentity);
          const observed = await readSuccessor(slot, claimsRoot, predecessor);
          if (!observed || !sameIdentity(observed.identity, installed.identity))
            throw cacheError("storage", "published successor reference changed");
          return { ...installed, lineage };
        } finally {
          await discardStagedClaim(claimsRoot, testHooks);
        }
      }
    } catch (error) {
      if (installed) {
        try {
          await settle(installed);
        } catch (failure) {
          throw cacheError("storage", "published claim settlement failed", failure);
        }
        throw storageError(error, "transaction claim publication failed");
      }
      if (!pendingStages.has(claimsRoot) && (await anchorMoved(claimsRoot, anchor))) continue;
      throw storageError(error, "transaction acquisition failed");
    }
    await delay(10);
  }
}

/** @param {string} claimsRoot @param {Identity} claimsIdentity @param {ClaimOwner|null} predecessor @param {Hooks} [hooks] */
async function stageClaim(claimsRoot, claimsIdentity, predecessor, hooks) {
  const ownerToken = token();
  const pid = process.pid;
  const namespace = `.cw-owner-${pid}.${ownerToken}`;
  const path = join(claimsRoot, namespace);
  const stage = join(claimsRoot, `.cw-stage-building-${pid}.${ownerToken}`);
  const entries = new Map([[claimsRoot, claimsIdentity]]);
  const checkpoints = new Set();
  const pending = { stage, ownerPath: path, entries, checkpoints };
  /** @type {Identity[]} */
  const proof = [];
  const create = async (/** @type {string} */ target, seal = false) => {
    const parent = dirname(target);
    await verifyDirectoryChain(parent, entries);
    await mkdir(target, { mode: 0o700 });
    const identity = await existingDirectory(target);
    entries.set(target, identity);
    await cacheBoundary(hooks, "claim-staging", "after-mkdir", target, identity);
    proof.push(identity);
    const prefix = seal ? ".cw-stage-" : ".cw-stage-building-";
    const building = join(claimsRoot, `.cw-stage-proof-building-${pid}.${ownerToken}`);
    await verifyDirectory(claimsRoot, claimsIdentity);
    await mkdir(building, { mode: 0o700 });
    const recordIdentity = await existingDirectory(building);
    entries.set(building, recordIdentity);
    const checkpoint = join(
      claimsRoot,
      `${prefix}${pid}.${ownerToken}.${encodeStageIdentities([...proof, recordIdentity])}`,
    );
    await moveVerifiedDirectory(building, checkpoint, entries);
    checkpoints.add(checkpoint);
    await syncCacheDirectory(claimsRoot, claimsIdentity);
    await cacheBoundary(hooks, "claim-staging", "before-open", target, identity);
    const handle = await open(target, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      await cacheBoundary(hooks, "claim-staging", "before-identity-read", target, identity);
      if (!sameIdentity(identity, identityOf(await handle.stat({ bigint: true }))))
        throw cacheError("storage", "opened claim stage directory changed");
      await verifyDirectoryChain(target, entries);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await syncCacheDirectory(dirname(target), entries.get(dirname(target)));
    return identity;
  };
  pendingStages.set(claimsRoot, pending);
  try {
    const stageIdentity = await create(stage);
    const identity = await create(path);
    await create(join(path, namespace));
    await create(join(path, ".cw-next"));
    await cacheBoundary(hooks, "claim-staging", "before-owner-sync", stage, stageIdentity);
    await verifyDirectoryChain(path, entries);
    await syncCacheDirectory(path, identity);
    const owner = { pid, token: ownerToken, identity, path };
    const ref = join(stage, ".cw-ref");
    const refIdentity = await create(ref);
    await create(join(ref, `.cw-ref-${claimFields(owner)}`), !predecessor);
    if (predecessor) await create(join(ref, `.cw-from-${claimFields(predecessor)}`), true);
    await cacheBoundary(hooks, "claim-staging", "after-owner-build", stage, stageIdentity);
    await verifyClaim(path, owner);
    return { owner, path: stage, identity: stageIdentity, ref, refIdentity, entries, checkpoints };
  } catch (error) {
    await discardStagedClaim(claimsRoot, hooks);
    throw error;
  }
}

/** @param {string} claimsRoot @param {Hooks} [hooks] */
async function discardStagedClaim(claimsRoot, hooks) {
  const pending = pendingStages.get(claimsRoot);
  if (!pending) return;
  const { entries, stage, ownerPath, checkpoints } = pending;
  await syncCacheDirectory(claimsRoot, entries.get(claimsRoot));
  if (entries.has(stage) && (await optionalDirectory(stage, entries.get(stage))))
    await syncCacheDirectory(stage, entries.get(stage));
  // Remove the unpublished owner before its reference and keep the
  // checkpoints until both have durably retired.
  const rank = (/** @type {string} */ path) =>
    checkpoints.has(path) ? 2 : path === ownerPath || path.startsWith(`${ownerPath}/`) ? 0 : 1;
  const known = [...entries].reverse().filter(([path]) => path !== claimsRoot);
  for (const [path, identity] of known.sort(([a], [b]) => rank(a) - rank(b))) {
    const parent = dirname(path);
    await cacheBoundary(hooks, "claim-stage-retirement", "before-remove", path, identity);
    await verifyDirectoryChain(parent, entries);
    if (await optionalDirectory(path, identity)) await rmdir(path);
    await syncCacheDirectory(parent, entries.get(parent));
    if (await optionalDirectory(path)) throw cacheError("storage", "claim staging entry reappeared");
    entries.delete(path);
  }
  pendingStages.delete(claimsRoot);
}

/** @param {string} claimsRoot @param {ClaimOwner} owner */
export const retiredOwnerPath = (claimsRoot, owner) => join(claimsRoot, `.cw-retired-${claimFields(owner)}`);

/** @param {string} claimsRoot @param {string} path @param {ClaimOwner} owner @param {Hooks} [hooks] */
export async function retireOwner(claimsRoot, path, owner, hooks) {
  const parent = await existingDirectory(claimsRoot);
  const { releaseIdentity } = await verifyClaim(path, owner);
  const { markers, identities } = await readRetirementMarkers(path, owner.identity, basename(path));
  if (!sameIdentity(markers.get(join(path, ".cw-released")), releaseIdentity))
    throw cacheError("storage", "claim release changed before compaction");
  const checkpoint = join(claimsRoot, `${RETIRED_CLAIM_PROOF}${owner.pid}.${owner.token}`);
  await cacheBoundary(hooks, "claim-retirement", "before-checkpoint", checkpoint, owner.identity);
  await verifyDirectory(claimsRoot, parent);
  await mkdir(checkpoint, { mode: 0o700 });
  const identity = await existingDirectory(checkpoint);
  await syncCacheDirectory(claimsRoot, parent);
  await cacheBoundary(hooks, "claim-retirement", "after-start-sync", checkpoint, identity);
  await verifyDirectory(checkpoint, identity);
  const fields = encodeStageIdentities([owner.identity, ...identities]);
  const record = join(checkpoint, RETIRED_CLAIM_RECORD + fields);
  await mkdir(record, { mode: 0o700 });
  const recordIdentity = await existingDirectory(record);
  await syncCacheDirectory(checkpoint, identity);
  const published = `${checkpoint}.${encodeStageIdentities([identity, recordIdentity])}`;
  await moveVerifiedDirectory(
    checkpoint,
    published,
    new Map([
      [claimsRoot, parent],
      [checkpoint, identity],
      [record, recordIdentity],
    ]),
  );
  await syncCacheDirectory(claimsRoot, parent);
  return published;
}
