import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename } from "node:fs/promises";
import { join } from "node:path";
import {
  cacheError,
  identityOf,
  openBoardArtParent,
  readBounded,
  sameIdentity,
  validDataPath,
} from "./board-art-cache-fs.mjs";
import { publishBinding, publishIntent, readBinding, retireIntent } from "./board-art-cache-intent.mjs";
import { registerBoardArtOperation } from "./board-art-cache-transaction.mjs";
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
    tx.mutationUncertain ||
    !validDataPath(target) ||
    !Buffer.isBuffer(bytes) ||
    bytes.length > MAX_PACK_BYTES
  )
    throw cacheError("invalid-input", "invalid replacement arguments");
  if (tx.mutating) throw cacheError("invalid-input", "overlapping cache replacement");
  tx.mutating = true;
  const snapshot = Buffer.from(bytes);
  return registerBoardArtOperation(tx, async () => {
    try {
      return await replaceSnapshot(tx, target, snapshot, options);
    } finally {
      tx.mutating = false;
    }
  });
}

/** @param {any} tx @param {string} target @param {Buffer} snapshot @param {{guard?:(peak:number)=>Promise<boolean>|boolean}} options */
async function replaceSnapshot(tx, target, snapshot, options) {
  const parts = target.split("/");
  const name = /** @type {string} */ (parts.pop());
  const relativeParent = parts.join("/");
  const parent = await openBoardArtParent(tx, relativeParent, { create: true, hooks: tx.testHooks });
  if ("status" in parent) throw cacheError("storage", "replacement parent is missing");
  let guardFailed = false;
  try {
    const old = await readBounded(parent, name, MAX_PACK_BYTES);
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
    const oldState =
      old.status === "present"
        ? { status: "present", identity: old.identity, bytes: old.bytes.length, sha256: sha256(old.bytes) }
        : { status: "missing" };
    const claimStat = await lstat(tx.claim.ownerPath, { bigint: true });
    const scratch = `.cw-scratch-${randomBytes(12).toString("hex")}`;
    const intent = {
      version: 1,
      pid: tx.claim.pid,
      token: tx.claim.token,
      claimIdentity: identityOf(claimStat),
      target,
      parentIdentity: parent.identity,
      old: oldState,
      next: { bytes: snapshot.length, sha256: sha256(snapshot) },
      scratch,
    };
    // A failed publication can leave a durable marker even when the call
    // rejects (for example, if the containing-directory sync fails).
    tx.mutationUncertain = true;
    await publishIntent(tx.root.path, intent, tx.testHooks);
    await hit(tx, "intent", "after", target);
    const path = join(parent.path, scratch);
    const handle = await open(
      path,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      const scratchIdentity = identityOf(await handle.stat({ bigint: true }));
      await publishBinding(tx.root.path, scratchIdentity);
      await hit(tx, "scratch-binding", "after", target, scratchIdentity);
      await hit(tx, "partial-write", "before", target, scratchIdentity);
      let offset = 0;
      while (offset < snapshot.length) {
        const { bytesWritten } = await handle.write(snapshot, offset, snapshot.length - offset, offset);
        if (!bytesWritten) throw cacheError("storage", "short cache write");
        offset += bytesWritten;
      }
      await handle.sync();
      const verify = await handle.stat({ bigint: true });
      if (verify.size !== BigInt(snapshot.length) || !sameIdentity(scratchIdentity, identityOf(verify)))
        throw cacheError("storage", "scratch changed during write");
      await hit(tx, "write-complete", "after", target, scratchIdentity);
    } finally {
      await handle.close();
    }
    const current = await readBounded(parent, name, MAX_PACK_BYTES);
    if (
      oldState.status === "missing"
        ? current.status !== "missing"
        : current.status !== "present" ||
          !sameIdentity(oldState.identity, current.identity) ||
          sha256(current.bytes) !== oldState.sha256
    )
      throw cacheError("storage", "replacement target changed");
    const scratchState = await lstat(path, { bigint: true });
    const binding = identityOf(scratchState);
    const marker = await readBinding(tx.root.path);
    if (!marker || !sameIdentity(binding, marker)) throw cacheError("storage", "scratch binding changed");
    await rename(path, join(parent.path, name));
    const targetBytes = await readBounded(parent, name, MAX_PACK_BYTES);
    if (
      targetBytes.status !== "present" ||
      !sameIdentity(targetBytes.identity, binding) ||
      sha256(targetBytes.bytes) !== sha256(snapshot)
    )
      throw cacheError("storage", "replacement rename did not bind target");
    await parent._handle.sync();
    await retireIntent(tx.root.path, tx.testHooks);
    tx.mutationUncertain = false;
    return { status: "committed", peakBytes };
  } catch (error) {
    if (guardFailed) throw error;
    if (errCode(error) === "BOARD_ART_CACHE_UNAVAILABLE") throw error;
    throw cacheError("storage", "atomic replacement failed", error);
  }
}
