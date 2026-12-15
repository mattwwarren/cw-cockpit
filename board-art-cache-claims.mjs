import { randomBytes } from "node:crypto";
import { lstat, mkdir, rename, rmdir } from "node:fs/promises";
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
import { errCode } from "./errors.mjs";

const MAX_DISCOVERY = 4096;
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
export async function verifyDirectory(/** @type {string} */ path, /** @type {{dev:string,ino:string}} */ expected) {
  const stat = await lstat(path, { bigint: true });
  const uid = BigInt(process.geteuid?.() ?? Number(stat.uid));
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.uid !== uid ||
    (Number(stat.mode) & 0o777) !== 0o700 ||
    !sameIdentity(identityOf(stat), expected)
  )
    throw cacheError("storage", "transaction directory identity changed");
}
export async function readOwner(/** @type {string} */ claimPath, /** @type {{dev:string,ino:string}} */ expected) {
  await verifyDirectory(claimPath, expected);
  const entries = await directoryNames(claimPath, 4);
  const owners = entries.filter((name) => /^\.cw-owner-(\d+)\.([a-f0-9]{32})$/.test(name));
  if (
    owners.length !== 1 ||
    entries.some((name) => ![owners[0], ".cw-next", ".cw-released", ".cw-finalizing"].includes(name))
  )
    throw cacheError("storage", "malformed transaction claim");
  const match = /^\.cw-owner-(\d+)\.([a-f0-9]{32})$/.exec(owners[0]);
  const pid = Number(match?.[1]);
  if (!Number.isSafeInteger(pid) || pid < 1) throw cacheError("storage", "invalid transaction PID");
  await existingDirectory(join(claimPath, owners[0]));
  let releaseIdentity = null;
  try {
    const proofPath = join(claimPath, ".cw-released");
    const proof = await existingDirectory(proofPath);
    if ((await directoryNames(proofPath, 1)).length) throw cacheError("storage", "nonempty transaction release proof");
    releaseIdentity = proof;
    await verifyDirectory(proofPath, releaseIdentity);
  } catch (error) {
    if (errCode(error) !== "ENOENT") throw error;
  }
  return { pid, token: /** @type {string} */ (match?.[2]), identity: expected, releaseIdentity };
}
/** @param {string} path @param {{pid:number,token:string,identity:{dev:string,ino:string}}} expected */
export async function verifyClaim(path, expected) {
  const owner = await readOwner(path, expected.identity);
  if (owner.pid !== expected.pid || owner.token !== expected.token)
    throw cacheError("storage", "transaction claim owner changed");
  return owner;
}
/** @param {ClaimOwner} owner */
function claimFields(owner) {
  return `${owner.pid}.${owner.token}.${owner.identity.dev}.${owner.identity.ino}`;
}

/** @param {string} slot @param {string} claimsRoot @param {ClaimOwner|null} predecessor */
async function readSuccessor(slot, claimsRoot, predecessor) {
  const reference = join(slot, "claim");
  const slotEntries = await directoryNames(slot, 1);
  if (!slotEntries.length) return null;
  if (slotEntries[0] !== "claim") throw cacheError("storage", "unexpected successor slot entry");
  const identityAtStart = await existingDirectory(reference);
  const entries = await directoryNames(reference, 2);
  const entry = entries.find((name) => name.startsWith(".cw-ref-"));
  const from = predecessor && `.cw-from-${claimFields(predecessor)}`;
  if (!entry || entries.length !== (from ? 2 : 1) || (from && !entries.includes(from)))
    throw cacheError("storage", "malformed successor reference");
  for (const marker of entries) await existingDirectory(join(reference, marker));
  const match = /^\.cw-ref-(\d+)\.([a-f0-9]{32})\.([0-9]{1,40})\.([0-9]{1,40})$/.exec(entry);
  if (match?.[0] !== entry) throw cacheError("storage", "malformed successor identity");
  const pid = Number(match[1]);
  if (!Number.isSafeInteger(pid) || pid < 1) throw cacheError("storage", "invalid successor PID");
  const identity = { dev: match[3], ino: match[4] };
  const path = join(claimsRoot, `.cw-owner-${pid}.${match[2]}`);
  const claim = await readOwner(path, identity);
  if (claim.pid !== pid || claim.token !== match[2]) throw cacheError("storage", "successor reference mismatch");
  await verifyDirectory(reference, identityAtStart);
  if (predecessor) await verifyClaim(predecessor.path, predecessor);
  return { ...claim, path };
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

/** @param {string} path @param {Identity} identity @param {string} name */
export async function readAnchorRecord(path, identity, name) {
  await verifyDirectory(path, identity);
  const entries = await directoryNames(path, 1);
  const record = /^\.cw-anchor-record-(\d+)\.([a-f0-9]{32})\.([0-9]{1,40})\.([0-9]{1,40})$/.exec(entries[0]);
  const sequence = Number(name.slice(".cw-anchor-".length));
  const pid = Number(record?.[1]);
  if (!record || !Number.isSafeInteger(sequence) || !Number.isSafeInteger(pid) || pid < 1)
    throw cacheError("storage", "invalid transaction anchor fields");
  const recordPath = join(path, entries[0]);
  await verifyDirectory(recordPath, identityOf(await lstat(recordPath, { bigint: true })));
  await verifyDirectory(path, identity);
  return {
    sequence,
    entry: entries[0],
    owner: { pid, token: record[2], identity: { dev: record[3], ino: record[4] } },
  };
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
  const confirmed = await confirmRelease(owner).catch((error) => {
    if (!pinnedParent || errCode(error) !== "ENOENT") throw error;
    return false;
  });
  if (confirmed) return;
  if (pinnedParent) {
    const claimsRoot = dirname(owner.path);
    await syncCacheDirectory(claimsRoot, pinnedParent);
    if (await confirmRelease({ ...owner, path: retiredOwnerPath(claimsRoot, owner) })) {
      await verifyDirectory(claimsRoot, pinnedParent);
      return;
    }
  }
  throw cacheError("storage", "transaction release proof is missing");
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

/** @param {string} path */
export async function existingDirectory(path) {
  const identity = identityOf(await lstat(path, { bigint: true }));
  await verifyDirectory(path, identity);
  return identity;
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
        const stage = await stageClaim(claimsRoot, predecessor);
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
          await cacheBoundary(testHooks, "successor-publication", "before-sync", slot, slotIdentity);
          await syncCacheDirectory(slot, slotIdentity);
          await syncCacheDirectory(stage.path, stage.identity);
          await cacheBoundary(testHooks, "successor-publication", "after-sync", slot, slotIdentity);
          await verifyDirectory(slot, slotIdentity);
          const observed = await readSuccessor(slot, claimsRoot, predecessor);
          if (!observed || !sameIdentity(observed.identity, installed.identity))
            throw cacheError("storage", "published successor reference changed");
          await rmdir(stage.path);
          await syncCacheDirectory(claimsRoot, claimsIdentity);
          return { ...installed, lineage };
        } finally {
          if (!installed) await discardStagedClaim(stage, claimsRoot);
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
      if (await anchorMoved(claimsRoot, anchor)) continue;
      throw storageError(error, "transaction acquisition failed");
    }
    await delay(10);
  }
}

/** @param {string} claimsRoot @param {ClaimOwner|null} predecessor */
async function stageClaim(claimsRoot, predecessor) {
  const ownerToken = token();
  const pid = process.pid;
  const namespace = `.cw-owner-${pid}.${ownerToken}`;
  const path = join(claimsRoot, namespace);
  const stage = join(claimsRoot, `.cw-stage-${pid}.${ownerToken}`);
  const stagedOwner = join(stage, namespace);
  const ref = join(stage, ".cw-ref");
  await mkdir(stage, { mode: 0o700 });
  const stageIdentity = await existingDirectory(stage);
  await mkdir(stagedOwner, { mode: 0o700 });
  const identity = await existingDirectory(stagedOwner);
  await mkdir(join(stagedOwner, namespace), { mode: 0o700 });
  await mkdir(join(stagedOwner, ".cw-next"), { mode: 0o700 });
  await syncCacheDirectory(stagedOwner, identity);
  await mkdir(ref, { mode: 0o700 });
  const owner = { pid, token: ownerToken, identity, path };
  const markers = [`.cw-ref-${claimFields(owner)}`];
  if (predecessor) markers.push(`.cw-from-${claimFields(predecessor)}`);
  for (const marker of markers) await mkdir(join(ref, marker), { mode: 0o700 });
  const refIdentity = await existingDirectory(ref);
  await syncCacheDirectory(ref, refIdentity);
  await syncCacheDirectory(stage, stageIdentity);
  await syncCacheDirectory(claimsRoot);
  await rename(stagedOwner, path);
  await syncCacheDirectory(claimsRoot);
  await syncCacheDirectory(stage, stageIdentity);
  await verifyClaim(path, owner);
  return { owner, path: stage, identity: stageIdentity, ref, refIdentity, markers };
}

/** @param {Awaited<ReturnType<typeof stageClaim>>} stage @param {string} claimsRoot */
async function discardStagedClaim({ owner, path, identity, ref, refIdentity, markers }, claimsRoot) {
  await verifyClaim(owner.path, owner);
  await verifyDirectory(path, identity);
  await verifyDirectory(ref, refIdentity);
  const namespace = basename(owner.path);
  const stagedOwner = join(path, namespace);
  await rename(owner.path, stagedOwner);
  await syncCacheDirectory(claimsRoot);
  await syncCacheDirectory(path, identity);
  await rmdir(join(stagedOwner, ".cw-next"));
  await rmdir(join(stagedOwner, namespace));
  await rmdir(stagedOwner);
  for (const marker of markers) await rmdir(join(ref, marker));
  await rmdir(ref);
  await rmdir(path);
  await syncCacheDirectory(claimsRoot);
}

/** @param {string} claimsRoot @param {string} path @param {ClaimOwner} owner */
export async function retireOwner(claimsRoot, path, owner) {
  const retired = retiredOwnerPath(claimsRoot, owner);
  await verifyClaim(path, owner);
  await rename(path, retired);
  await syncCacheDirectory(claimsRoot);
  return retired;
}

/** @param {string} claimsRoot @param {ClaimOwner} owner */
export const retiredOwnerPath = (claimsRoot, owner) => join(claimsRoot, `.cw-retired-${claimFields(owner)}`);
