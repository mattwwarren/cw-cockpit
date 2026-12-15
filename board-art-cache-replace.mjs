import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename } from "node:fs/promises";
import { join } from "node:path";
import { verifyClaim, verifyDirectory } from "./board-art-cache-claims.mjs";
import {
  cacheError,
  identityOf,
  openCacheParent,
  readCacheFile,
  sameIdentity,
  syncParent,
  validDataPath,
  verifyParentHandle,
} from "./board-art-cache-fs.mjs";
import { publishBinding, publishIntent, readBinding, retireIntent } from "./board-art-cache-intent.mjs";
import { matchesReplacementState } from "./board-art-cache-recovery.mjs";
import { MAX_PACK_BYTES, sha256 } from "./board-art-contract.mjs";
import { errCode } from "./errors.mjs";

/** Await one invocation-scoped boundary hook. @param {any} tx @param {string} phase @param {string} boundary @param {string} target @param {any} [identity] */
async function hit(tx, phase, boundary, target, identity) {
  await tx.testHooks?.onBoundary?.({ phase, boundary, target, identity, occurrence: 1 });
}

/** @param {any} tx @param {string} target @param {Buffer} bytes @param {{guard?:(peak:number)=>Promise<boolean>|boolean}} [options] */
export function replaceBoardArtFile(tx, target, bytes, options = {}) {
  if (
    !tx?.active ||
    typeof tx.admit !== "function" ||
    !options ||
    (options.guard !== undefined && typeof options.guard !== "function") ||
    tx.mutationUncertain ||
    !validDataPath(target) ||
    !Buffer.isBuffer(bytes) ||
    bytes.length > MAX_PACK_BYTES
  )
    throw cacheError("invalid-input", "invalid replacement arguments");
  if (tx.mutating) throw cacheError("invalid-input", "overlapping cache replacement");
  tx.mutating = true;
  const snapshot = Buffer.from(bytes);
  return tx.admit(async (/** @type {number} */ index) => {
    try {
      return await replaceSnapshot(tx, target, snapshot, options, index);
    } finally {
      tx.mutating = false;
    }
  });
}

/** @param {any} tx @param {string} target @param {Buffer} snapshot @param {{guard?:(peak:number)=>Promise<boolean>|boolean}} options @param {number} index */
async function replaceSnapshot(tx, target, snapshot, options, index) {
  const parts = target.split("/");
  const name = /** @type {string} */ (parts.pop());
  const relativeParent = parts.join("/");
  const parent = await openCacheParent(tx.root, relativeParent, { tx, hooks: tx.testHooks });
  if ("status" in parent) throw cacheError("storage", "replacement parent is missing");
  tx.closes[index] = parent.close;
  let guardFailed = false;
  try {
    const old = await readCacheFile(parent, name, MAX_PACK_BYTES);
    const oldBytes = old.status === "present" ? old.bytes.length : 0;
    const peakBytes = oldBytes + snapshot.length;
    if (options.guard) {
      let allowed;
      try {
        allowed = await options.guard(peakBytes);
      } catch (error) {
        guardFailed = true;
        throw error;
      }
      if (typeof allowed !== "boolean") throw cacheError("invalid-input", "replacement guard must return boolean");
      if (!allowed) return { status: "declined", peakBytes };
    }
    /** @type {{status:"missing"}|{status:"present",identity:import("./board-art-cache-fs.mjs").Identity,bytes:number,sha256:string}} */
    const oldState =
      old.status === "present"
        ? { status: "present", identity: old.identity, bytes: old.bytes.length, sha256: sha256(old.bytes) }
        : { status: "missing" };
    const claim = await verifyClaim(tx.claim.path, tx.claim);
    if (!matchesReplacementState(oldState, await readCacheFile(parent, name, MAX_PACK_BYTES)))
      throw cacheError("storage", "replacement target changed before intent");
    const scratch = `.cw-scratch-${randomBytes(12).toString("hex")}`;
    const intent = {
      version: 1,
      pid: tx.claim.pid,
      token: tx.claim.token,
      claimIdentity: claim.identity,
      target,
      parentIdentity: parent.identity,
      old: oldState,
      next: { bytes: snapshot.length, sha256: sha256(snapshot) },
      scratch,
    };
    // A failed publication can leave a durable marker even when the call
    // rejects (for example, if the containing-directory sync fails).
    tx.mutationUncertain = true;
    const unitIdentity = await publishIntent(tx.origin, intent);
    const unit = join(tx.root.path, "replacement-active");
    await hit(tx, "intent", "after", target);
    const path = join(parent.path, scratch);
    await verifyParentHandle(parent);
    const handle = await open(
      path,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600,
    );
    const scratchStat = await handle.stat({ bigint: true }).catch(async (error) => {
      await handle.close();
      throw error;
    });
    const scratchIdentity = identityOf(scratchStat);
    let synced;
    try {
      const verifyScratch = async () => {
        await verifyParentHandle(parent);
        for (const stat of [await handle.stat({ bigint: true }), await lstat(path, { bigint: true })]) {
          if (
            !stat.isFile() ||
            stat.nlink !== 1n ||
            stat.size !== 0n ||
            !sameIdentity(scratchIdentity, identityOf(stat))
          )
            throw cacheError("storage", "exclusive scratch identity changed");
        }
      };
      await verifyScratch();
      await publishBinding(tx.origin, unitIdentity, scratchIdentity);
      await hit(tx, "scratch-binding", "after", target, scratchIdentity);
      await hit(tx, "partial-write", "before", target, scratchIdentity);
      await verifyScratch();
      let offset = 0;
      while (offset < snapshot.length) {
        const length = Math.min(64 * 1024, snapshot.length - offset);
        const { bytesWritten } = await handle.write(snapshot, offset, length, offset);
        if (!bytesWritten) throw cacheError("storage", "short cache write");
        offset += bytesWritten;
        if (offset === bytesWritten) await hit(tx, "partial-write", "after", target, scratchIdentity);
      }
      await handle.sync();
      synced = await handle.stat({ bigint: true });
      if (synced.size !== BigInt(snapshot.length) || !sameIdentity(scratchIdentity, identityOf(synced)))
        throw cacheError("storage", "scratch changed during write");
      await hit(tx, "write-complete", "after", target, scratchIdentity);
    } finally {
      await handle.close();
    }
    const expected = { status: "present", identity: scratchIdentity, ...intent.next };
    await hit(tx, "target-rename", "before", target, scratchIdentity);
    await verifyDirectory(unit, unitIdentity);
    const marker = await readBinding(unit);
    if (
      !sameIdentity(marker, scratchIdentity) ||
      !matchesReplacementState(expected, await readCacheFile(parent, scratch, intent.next.bytes))
    )
      throw cacheError("storage", "scratch binding or contents changed");
    if (!matchesReplacementState(oldState, await readCacheFile(parent, name, MAX_PACK_BYTES)))
      throw cacheError("storage", "replacement target changed");
    await verifyParentHandle(parent);
    const staged = await lstat(path, { bigint: true });
    if (
      !staged.isFile() ||
      staged.nlink !== 1n ||
      staged.size !== BigInt(intent.next.bytes) ||
      staged.mtimeNs !== synced.mtimeNs ||
      staged.ctimeNs !== synced.ctimeNs ||
      !sameIdentity(scratchIdentity, identityOf(staged))
    )
      throw cacheError("storage", "scratch changed before rename");
    const destination = join(parent.path, name);
    const named = await lstat(destination, { bigint: true }).catch((error) => {
      if (errCode(error) === "ENOENT") return null;
      throw error;
    });
    if (
      oldState.status === "missing"
        ? named !== null
        : !named?.isFile() ||
          named.nlink !== 1n ||
          named.size !== BigInt(oldState.bytes) ||
          !sameIdentity(oldState.identity, identityOf(named))
    )
      throw cacheError("storage", "replacement target changed before rename");
    await rename(path, destination);
    await hit(tx, "target-rename", "after", target, scratchIdentity);
    if (!matchesReplacementState(expected, await readCacheFile(parent, name, MAX_PACK_BYTES)))
      throw cacheError("storage", "replacement rename did not bind target");
    await syncParent(parent, "replacement-target");
    if (
      !matchesReplacementState(expected, await readCacheFile(parent, name, MAX_PACK_BYTES)) ||
      (await readCacheFile(parent, scratch, intent.next.bytes)).status !== "missing"
    )
      throw cacheError("storage", "replacement outcome changed during sync");
    await retireIntent(tx.origin, "replacement-active", unitIdentity, claim);
    tx.mutationUncertain = false;
    return { status: "committed", peakBytes };
  } catch (error) {
    if (guardFailed) throw error;
    if (errCode(error) === "BOARD_ART_CACHE_UNAVAILABLE") throw error;
    throw cacheError("storage", "atomic replacement failed", error);
  }
}
