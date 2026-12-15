import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { confirmRelease, verifyClaim, verifyDirectory } from "./board-art-cache-claims.mjs";
import {
  cacheError,
  identityOf,
  openCacheParent,
  readCacheFile,
  removeCacheFile,
  sameIdentity,
  scratchName,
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
} from "./board-art-cache-intent.mjs";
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
    Number.isSafeInteger(value?.bytes) && value.bytes >= 0 && value.bytes <= MAX_PACK_BYTES && isHash(value.sha256)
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
      const applied =
        binding && matchesReplacementState({ status: "present", identity: binding, ...intent.next }, target);
      const settled = applied ? { status: "present", identity: binding, ...intent.next } : intent.old;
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
