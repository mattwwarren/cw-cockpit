import { lstat, rmdir } from "node:fs/promises";
import { join } from "node:path";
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
import { isHash, MAX_PACK_BYTES, sha256 } from "./board-art-contract.mjs";
import { errCode } from "./errors.mjs";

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
    await discardUnpublishedIntents(origin);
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

/** @param {string} claimsRoot @param {string} retired */
export async function finishRetiredOwner(claimsRoot, retired) {
  const name = retired.slice(retired.lastIndexOf("/") + 1);
  const match = /^\.cw-retired-(\d+)\.([a-f0-9]{32})\.([0-9]{1,40})\.([0-9]{1,40})$/.exec(name);
  if (!match) throw cacheError("storage", "malformed retired claim name");
  const identity = { dev: match[3], ino: match[4] };
  await syncCacheDirectory(claimsRoot);
  await verifyDirectory(retired, identity);
  const pin = await optionalDirectory(join(retired, ".cw-finalizing"));
  if (pin) {
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid) || pid < 1) throw cacheError("storage", "invalid finalizing claim PID");
    if (!pidDead(pid)) return;
    await verifyClaim(retired, { pid, token: match[2], identity });
    await verifyDirectory(join(retired, ".cw-finalizing"), pin);
    await rmdir(join(retired, ".cw-finalizing"));
    await syncCacheDirectory(retired, identity);
  }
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

/** @param {string} path */
async function optionalDirectory(path) {
  try {
    return await existingDirectory(path);
  } catch (error) {
    if (errCode(error) === "ENOENT") return null;
    throw error;
  }
}

/** Under the acquired successor, reclaim only exact stages whose process is gone.
 * @param {string} claimsRoot @param {string[]} names @param {import('./board-art-cache-fs.mjs').Hooks} [hooks]
 */
export async function discardDeadClaimStages(claimsRoot, names, hooks) {
  const claimsIdentity = await existingDirectory(claimsRoot);
  for (const stageName of names) {
    const match = /^\.cw-stage-([1-9]\d*)\.([a-f0-9]{32})$/.exec(stageName);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid)) throw cacheError("storage", "invalid staged claim PID");
    const stage = join(claimsRoot, stageName);
    const identity = await optionalDirectory(stage);
    if (!identity || !pidDead(pid)) continue;
    const afterProbe = await optionalDirectory(stage);
    if (!afterProbe) continue;
    await verifyDirectory(stage, identity);
    await syncCacheDirectory(claimsRoot, claimsIdentity);
    await syncCacheDirectory(stage, identity);
    const token = match[2];
    const namespace = `.cw-owner-${pid}.${token}`;
    const entries = await directoryNames(stage, 2);
    if (entries.some((entry) => entry !== namespace && entry !== ".cw-ref"))
      throw cacheError("storage", "unexpected claim staging entry");
    const path = join(claimsRoot, namespace);
    const stagedOwner = join(stage, namespace);
    const ref = join(stage, ".cw-ref");
    if (entries.includes(".cw-ref")) {
      const refIdentity = await existingDirectory(ref);
      const markers = await directoryNames(ref, 2);
      for (const marker of markers) {
        if (!/^\.cw-(?:ref|from)-[1-9]\d*\.[a-f0-9]{32}\.[0-9]{1,40}\.[0-9]{1,40}$/.test(marker))
          throw cacheError("storage", "invalid staged reference marker");
        await existingDirectory(join(ref, marker));
      }
      const ownerIdentity = await optionalDirectory(path);
      if (ownerIdentity) {
        // Publication moves this reference out of the stage. Its survival,
        // together with the exact namespace and an empty successor slot,
        // establishes that this is an unpublished owner.
        const exact = `.cw-ref-${pid}.${token}.${ownerIdentity.dev}.${ownerIdentity.ino}`;
        const owner = await verifyClaim(path, { pid, token, identity: ownerIdentity });
        const slot = join(path, ".cw-next");
        await existingDirectory(slot);
        if (
          entries.includes(namespace) ||
          !markers.includes(exact) ||
          owner.releaseIdentity ||
          (await directoryNames(slot, 1)).length
        )
          throw cacheError("storage", "ambiguous unpublished claim");
        await verifyDirectory(ref, refIdentity);
        await verifyDirectory(stage, identity);
        await verifyDirectory(claimsRoot, claimsIdentity);
        await finishRetiredOwner(claimsRoot, await retireOwner(claimsRoot, path, { ...owner, path }));
      }
      await verifyDirectory(ref, refIdentity);
      await removeReference(ref);
    }
    if (entries.includes(namespace)) {
      const stagedIdentity = await existingDirectory(stagedOwner);
      for (const entry of await directoryNames(stagedOwner, 2)) {
        if (entry !== ".cw-next" && entry !== namespace)
          throw cacheError("storage", "invalid unpublished claim marker");
        const marker = join(stagedOwner, entry);
        await existingDirectory(marker);
        await rmdir(marker);
      }
      await verifyDirectory(stagedOwner, stagedIdentity);
      await rmdir(stagedOwner);
    }
    await syncCacheDirectory(stage, identity);
    await rmdir(stage);
    await syncCacheDirectory(claimsRoot, claimsIdentity);
    await cacheBoundary(hooks, "claim-stage-retirement", "after-parent-sync", claimsRoot, claimsIdentity);
    await verifyDirectory(claimsRoot, claimsIdentity);
  }
}
