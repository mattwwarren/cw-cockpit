import { lstat, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  confirmRelease,
  existingDirectory,
  pidDead,
  retireOwner,
  verifyClaim,
  verifyDirectory,
} from "./board-art-cache-claims.mjs";
import {
  cacheBoundary,
  cacheError,
  directoryNames,
  identityOf,
  openCacheParent,
  readCacheFile,
  removeCacheFile,
  sameIdentity,
  storageError,
  syncCacheDirectory,
  syncParent,
  validDataPath,
  validIdentity,
} from "./board-art-cache-fs.mjs";
import {
  cleanupEvidence,
  discardUnpublishedIntents,
  discoverEvidence,
  finishCleanup,
  readBinding,
  readIntent,
  retireIntent,
  scratchName,
} from "./board-art-cache-intent.mjs";
import { optionalDirectory, verifyDirectoryChain } from "./board-art-cache-root.mjs";
import { isHash, MAX_PACK_BYTES, sha256 } from "./board-art-contract.mjs";

/** @param {any} state @param {import('./board-art-cache-fs.mjs').ReadResult} file */
export function matchesReplacementState(state, file) {
  return state.status === "missing"
    ? file.status === "missing"
    : file.status === "present" &&
        sameIdentity(file.identity, state.identity) &&
        file.bytes.length === state.bytes &&
        sha256(file.bytes) === state.sha256;
}

/** @param {any} tx @param {import('./board-art-cache-intent.mjs').Owner} owner */
async function authenticate(tx, owner) {
  const sameClaim = (/** @type {any} */ claim) =>
    claim.pid === owner.pid && claim.token === owner.token && sameIdentity(claim.identity, owner.identity);
  if (sameClaim(tx.claim)) {
    await verifyClaim(tx.claim.path, owner);
    return;
  }
  const predecessor = tx.claim.lineage.find(sameClaim);
  if (!predecessor || !(await confirmRelease(predecessor)))
    throw cacheError("storage", "replacement claim is outside the authorized lineage");
}

/** @param {any} value */
function validDigest(value) {
  return (
    Number.isSafeInteger(value?.bytes) &&
    value.bytes >= 0 &&
    value.bytes <= MAX_PACK_BYTES &&
    isHash(value.sha256) &&
    value.sha256.length === 64
  );
}

/** Reconcile one interrupted replacement before callback admission. @param {any} tx */
export async function reconcileBoardArt(tx) {
  const origin = tx.origin;
  try {
    await discardUnpublishedIntents(origin, (owner) => authenticate(tx, owner));
    const location = await discoverEvidence(origin);
    if (!location) return;
    const cleanup = cleanupEvidence(location);
    if (cleanup) {
      await authenticate(tx, cleanup.owner);
      await finishCleanup(origin, location, cleanup.identity);
      return;
    }
    const unit = join(origin.path, location);
    const identity = identityOf(await lstat(unit, { bigint: true }));
    await verifyDirectory(unit, identity);
    const intent = await readIntent(unit);
    const validOld =
      intent.old?.status === "missing" ||
      (intent.old?.status === "present" && validDigest(intent.old) && validIdentity(intent.old.identity));
    if (
      intent.version !== 1 ||
      !validDataPath(intent.target) ||
      typeof intent.scratch !== "string" ||
      !scratchName(intent.scratch) ||
      !validDigest(intent.next) ||
      Object.keys(intent.next).length !== 2 ||
      !validOld ||
      !validIdentity(intent.parentIdentity) ||
      !validIdentity(intent.claimIdentity) ||
      !sameIdentity(origin.identity, intent.originIdentity) ||
      !sameIdentity(identity, intent.unitIdentity) ||
      !Number.isSafeInteger(intent.pid) ||
      intent.pid < 1 ||
      typeof intent.token !== "string" ||
      /^[a-f0-9]{32}$/.exec(intent.token)?.[0] !== intent.token
    )
      throw cacheError("storage", "malformed replacement evidence");
    const owner = { pid: intent.pid, token: intent.token, identity: intent.claimIdentity };
    await authenticate(tx, owner);
    await syncCacheDirectory(unit, identity);
    const binding = await readBinding(unit);
    await verifyDirectory(unit, identity);
    const parts = intent.target.split("/");
    const name = parts.pop();
    const parent = await openCacheParent(tx.root, parts.join("/"), { tx, hooks: tx.testHooks });
    if ("status" in parent) throw cacheError("storage", "replacement parent is missing");
    try {
      if (!sameIdentity(parent.identity, intent.parentIdentity))
        throw cacheError("storage", "replacement parent changed");
      const target = await readCacheFile(parent, name, MAX_PACK_BYTES);
      const scratch = await readCacheFile(parent, intent.scratch, intent.next.bytes);
      const newState = { status: "present", identity: binding, bytes: intent.next.bytes, sha256: intent.next.sha256 };
      const applied = binding && matchesReplacementState(newState, target);
      const settled = applied ? newState : intent.old;
      if (!matchesReplacementState(settled, target))
        throw cacheError("storage", "replacement target state is ambiguous");
      if (
        scratch.status === "present" &&
        (applied ||
          location === "replacement-retiring" ||
          !sameIdentity(scratch.identity, binding) ||
          (scratch.bytes.length === intent.next.bytes && sha256(scratch.bytes) !== intent.next.sha256))
      )
        throw cacheError("storage", "unbound or invalid replacement scratch");
      if (!applied && binding && location === "replacement-active") {
        await removeCacheFile(parent, intent.scratch, {
          parentIdentity: intent.parentIdentity,
          identity: binding,
          content:
            scratch.status === "present" ? { bytes: scratch.bytes.length, sha256: sha256(scratch.bytes) } : undefined,
        });
      }
      await syncParent(parent, "replacement-target");
      if (
        !matchesReplacementState(settled, await readCacheFile(parent, name, MAX_PACK_BYTES)) ||
        (await readCacheFile(parent, intent.scratch, intent.next.bytes)).status !== "missing" ||
        (binding ? !sameIdentity(binding, await readBinding(unit)) : (await readBinding(unit)) !== null)
      )
        throw cacheError("storage", "replacement outcome changed during recovery");
      await retireIntent(origin, location, identity, owner);
    } finally {
      await parent.close();
    }
  } catch (error) {
    throw storageError(error, "replacement reconciliation failed");
  }
}

/** @typedef {import('./board-art-cache-fs.mjs').Identity} Identity */
/** @typedef {import('./board-art-cache-fs.mjs').Hooks} Hooks */

/** @param {string} claimsRoot @param {string} retired */
export async function finishRetiredOwner(claimsRoot, retired) {
  const name = retired.slice(retired.lastIndexOf("/") + 1);
  const match = /^\.cw-retired-([1-9]\d*)\.([a-f0-9]{32})\.([0-9]{1,40})\.([0-9]{1,40})$/.exec(name);
  const pid = Number(match?.[1]);
  if (match?.[0] !== name || !Number.isSafeInteger(pid)) throw cacheError("storage", "malformed retired claim name");
  const identity = { dev: match[3], ino: match[4] };
  const claimsIdentity = await existingDirectory(claimsRoot);
  await syncCacheDirectory(claimsRoot, claimsIdentity);
  await verifyDirectory(retired, identity);
  const known = new Map([
    [claimsRoot, claimsIdentity],
    [retired, identity],
  ]);
  const pin = await optionalDirectory(join(retired, ".cw-finalizing"));
  if (pin) {
    if (!pidDead(pid)) return;
    await verifyClaim(retired, { pid, token: match[2], identity });
    const marker = join(retired, ".cw-finalizing");
    await verifyDirectoryChain(retired, known);
    await verifyDirectory(marker, pin);
    await rmdir(marker);
    await syncCacheDirectory(retired, identity);
  }
  await readClaimDirectories(retired, `.cw-owner-${pid}.${match[2]}`, known);
  await removeDirectories(known);
}

/** @param {string} path @param {string} ownerMarker @param {Map<string,Identity>} known */
async function readClaimDirectories(path, ownerMarker, known) {
  for (const entry of await directoryNames(path, 4)) {
    const child = join(path, entry);
    if (entry !== ".cw-next" && entry !== ".cw-released" && entry !== ownerMarker)
      throw cacheError("storage", "unknown claim evidence during compaction");
    known.set(child, await existingDirectory(child));
    if (entry !== ".cw-next") continue;
    for (const ref of await directoryNames(child, 1)) {
      if (ref !== "claim") throw cacheError("storage", "unknown successor evidence during compaction");
      const reference = join(child, ref);
      known.set(reference, await existingDirectory(reference));
      await readReference(reference, known);
    }
  }
}

/** @param {string} path @param {Map<string,Identity>} known */
async function readReference(path, known) {
  const entries = await directoryNames(path, 2);
  for (const entry of entries) {
    if (/^\.cw-(?:from|ref)-[1-9]\d*\.[a-f0-9]{32}\.[0-9]{1,40}\.[0-9]{1,40}$/.exec(entry)?.[0] !== entry)
      throw cacheError("storage", "invalid successor reference marker");
    const marker = join(path, entry);
    known.set(marker, await existingDirectory(marker));
  }
  return entries;
}

/** @param {Map<string,Identity>} known @param {Hooks} [hooks] */
async function removeDirectories(known, hooks) {
  for (const [path, identity] of [...known].reverse()) {
    const parent = dirname(path);
    const parentIdentity = known.get(parent);
    if (!parentIdentity) break;
    await cacheBoundary(hooks, "claim-stage-retirement", "before-remove", path, identity);
    await verifyDirectoryChain(path, known);
    await rmdir(path);
    await syncCacheDirectory(parent, parentIdentity);
  }
}

/** Under the acquired successor, reclaim only exact stages whose process is gone.
 * @param {string} claimsRoot @param {string[]} names @param {Hooks} [hooks]
 */
export async function discardDeadClaimStages(claimsRoot, names, hooks) {
  const claimsIdentity = await existingDirectory(claimsRoot);
  for (const stageName of names) {
    const match = /^\.cw-stage-([1-9]\d*)\.([a-f0-9]{32})$/.exec(stageName);
    if (match?.[0] !== stageName) continue;
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid)) throw cacheError("storage", "invalid staged claim PID");
    const stage = join(claimsRoot, stageName);
    const identity = await optionalDirectory(stage);
    if (!identity || !pidDead(pid)) continue;
    const known = new Map([
      [claimsRoot, claimsIdentity],
      [stage, identity],
    ]);
    if (!(await optionalDirectory(stage, identity))) continue;
    await verifyDirectoryChain(stage, known);
    await syncCacheDirectory(claimsRoot, claimsIdentity);
    await syncCacheDirectory(stage, identity);
    const token = match[2];
    const namespace = `.cw-owner-${pid}.${token}`;
    const entries = await directoryNames(stage, 2);
    for (const entry of entries) {
      if (entry !== namespace && entry !== ".cw-ref") throw cacheError("storage", "unexpected claim staging entry");
      const directory = join(stage, entry);
      known.set(directory, await existingDirectory(directory));
      if (entry === namespace) {
        for (const marker of await directoryNames(directory, 2)) {
          if (marker !== ".cw-next" && marker !== namespace)
            throw cacheError("storage", "invalid unpublished claim marker");
          const path = join(directory, marker);
          known.set(path, await existingDirectory(path));
        }
      } else {
        const markers = await readReference(directory, known);
        await retireUnpublishedOwner(claimsRoot, namespace, pid, token, directory, markers, known, hooks);
      }
    }
    await removeDirectories(known, hooks);
    await cacheBoundary(hooks, "claim-stage-retirement", "after-parent-sync", claimsRoot, claimsIdentity);
    await verifyDirectory(claimsRoot, claimsIdentity);
  }
}

/** @param {string} claimsRoot @param {string} namespace @param {number} pid @param {string} token
 * @param {string} ref @param {string[]} markers @param {Map<string,Identity>} stage @param {Hooks} [hooks]
 */
async function retireUnpublishedOwner(claimsRoot, namespace, pid, token, ref, markers, stage, hooks) {
  const path = join(claimsRoot, namespace);
  const identity = await optionalDirectory(path);
  if (!identity) return;
  const owner = await verifyClaim(path, { pid, token, identity });
  const slot = join(path, ".cw-next");
  const ownerMarker = join(path, namespace);
  const known = new Map([
    [claimsRoot, /** @type {Identity} */ (stage.get(claimsRoot))],
    [path, identity],
    [ownerMarker, await existingDirectory(ownerMarker)],
    [slot, await existingDirectory(slot)],
  ]);
  // The reference survives in the stage only if publication never installed it.
  const exact = `.cw-ref-${pid}.${token}.${identity.dev}.${identity.ino}`;
  if (
    (await optionalDirectory(join(dirname(ref), namespace))) ||
    !markers.includes(exact) ||
    owner.releaseIdentity ||
    (await directoryNames(slot, 1)).length ||
    (await directoryNames(path, 2)).length !== 2
  )
    throw cacheError("storage", "ambiguous unpublished claim");
  await cacheBoundary(hooks, "claim-stage-retirement", "before-owner-retirement", path, identity);
  await verifyDirectoryChain(join(ref, exact), stage);
  for (const directory of known.keys()) await verifyDirectoryChain(directory, known);
  const retired = await retireOwner(claimsRoot, path, { ...owner, path });
  const moved = new Map(
    [...known].map(([directory, id]) => [
      directory === claimsRoot ? directory : retired + directory.slice(path.length),
      id,
    ]),
  );
  await removeDirectories(moved, hooks);
}
