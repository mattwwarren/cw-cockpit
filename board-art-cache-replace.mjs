import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { existingDirectory, verifyClaim } from "./board-art-cache-claims.mjs";
import {
  cacheError,
  identityOf,
  openCacheParent,
  readCacheFile,
  sameIdentity,
  syncParent,
  validDataPath,
  validIdentity,
  verifyParentHandle,
} from "./board-art-cache-fs.mjs";
import {
  publishBinding,
  publishIntent,
  readMarkers,
  retireIntent,
  scratchName,
  verifyMarkers,
} from "./board-art-cache-intent.mjs";
import { BINDING, INTENT } from "./board-art-cache-root.mjs";
import { isHash, MAX_PACK_BYTES, sha256 } from "./board-art-contract.mjs";
import { errCode } from "./errors.mjs";

/** Await one invocation-scoped boundary hook. @param {any} tx @param {string} phase @param {string} boundary @param {string} target @param {any} [identity] */
async function hit(tx, phase, boundary, target, identity) {
  await tx.testHooks?.onBoundary?.({ phase, boundary, target, identity, occurrence: 1 });
}

/** @param {any} tx @param {string} target @param {Buffer} bytes @param {{guard?:(peak:number)=>Promise<boolean>|boolean}} [options] */
export function replaceBoardArtFile(tx, target, bytes, options = {}) {
  if (!tx?.active || typeof tx.admit !== "function" || typeof tx.mutate !== "function")
    throw cacheError("invalid-input", "invalid replacement transaction");
  if (
    !options ||
    (options.guard !== undefined && typeof options.guard !== "function") ||
    !validDataPath(target) ||
    !Buffer.isBuffer(bytes) ||
    bytes.length > MAX_PACK_BYTES
  )
    return tx.admit(async () => {
      throw cacheError("invalid-input", "invalid replacement arguments");
    });
  const snapshot = Buffer.from(bytes);
  return tx.mutate((/** @type {number} */ index) => replaceSnapshot(tx, target, snapshot, options, index));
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
    const claimPath = tx.claim.path;
    const claim = await verifyClaim(claimPath, tx.claim);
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
    const {
      identity: unitIdentity,
      markers,
      unit,
    } = await publishIntent(tx.origin, intent, { ...claim, path: claimPath });
    await hit(tx, "intent", "after", target);
    await verifyMarkers(unit, unitIdentity, markers);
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
      await publishBinding(tx.origin, unit, unitIdentity, scratchIdentity, markers);
      await hit(tx, "scratch-binding", "after", target, scratchIdentity);
      await hit(tx, "partial-write", "before", target, scratchIdentity);
      await verifyMarkers(unit, unitIdentity, markers);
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
    if (!matchesReplacementState(expected, await readCacheFile(parent, scratch, intent.next.bytes)))
      throw cacheError("storage", "scratch contents changed");
    if (!matchesReplacementState(oldState, await readCacheFile(parent, name, MAX_PACK_BYTES)))
      throw cacheError("storage", "replacement target changed");
    await verifyMarkers(unit, unitIdentity, markers);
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
    const verifyOutcome = () =>
      verifyReplacementOutcome(parent, intent.parentIdentity, name, expected, scratch, intent.next.bytes);
    await verifyOutcome();
    await retireIntent(tx.origin, unit, "replacement-active", unitIdentity, markers, true, verifyOutcome);
    tx.mutationUncertain = false;
    return { status: "committed", peakBytes };
  } catch (error) {
    if (guardFailed) throw error;
    if (errCode(error) === "BOARD_ART_CACHE_UNAVAILABLE") throw error;
    throw cacheError("storage", "atomic replacement failed", error);
  }
}

/** @typedef {import("./board-art-cache-fs.mjs").Identity} Identity */

/** @param {any} state @param {import('./board-art-cache-fs.mjs').ReadResult} file */
export function matchesReplacementState(state, file) {
  return state.status === "missing"
    ? file.status === "missing"
    : file.status === "present" &&
        sameIdentity(file.identity, state.identity) &&
        file.bytes.length === state.bytes &&
        sha256(file.bytes) === state.sha256;
}

/** @param {import('./board-art-cache-fs.mjs').ParentHandle} parent @param {Identity} identity @param {string} name @param {any} settled @param {string} scratch @param {number} limit */
export async function verifyReplacementOutcome(parent, identity, name, settled, scratch, limit) {
  if (
    !sameIdentity(parent.identity, identity) ||
    !matchesReplacementState(settled, await readCacheFile(parent, name, MAX_PACK_BYTES)) ||
    (await readCacheFile(parent, scratch, limit)).status !== "missing" ||
    !matchesReplacementState(settled, await readCacheFile(parent, name, MAX_PACK_BYTES))
  )
    throw cacheError("storage", "replacement outcome changed during retirement");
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

/** @param {any} intent @param {Identity} originIdentity @param {Identity} identity */
export function validateReplacementIntent(intent, originIdentity, identity) {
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
    !sameIdentity(originIdentity, intent.originIdentity) ||
    !sameIdentity(identity, intent.unitIdentity) ||
    !Number.isSafeInteger(intent.pid) ||
    intent.pid < 1 ||
    typeof intent.token !== "string" ||
    /^[a-f0-9]{32}$/.exec(intent.token)?.[0] !== intent.token
  )
    throw cacheError("storage", "malformed replacement evidence");
  return { pid: intent.pid, token: intent.token, identity: intent.claimIdentity };
}

/** @param {string} unit @param {import('./board-art-cache-intent.mjs').Markers} [markers] */
export async function readIntent(unit, markers) {
  const entries = [...(markers ?? (await readMarkers(unit, await existingDirectory(unit)))).keys()];
  const chunks = entries.filter((name) => name.startsWith(".cw-intent-")).sort();
  if (!chunks.length || chunks.length > 80) throw cacheError("storage", "replacement intent chunk count is invalid");
  const encodedParts = [];
  for (let index = 0; index < chunks.length; index++) {
    const match = INTENT.exec(chunks[index]);
    if (!match || Number(match[1]) !== index) throw cacheError("storage", "malformed intent sequence");
    encodedParts.push(match[2]);
  }
  const encoded = encodedParts.join("");
  try {
    const bytes = Buffer.from(encoded, "base64url");
    if (bytes.toString("base64url") !== encoded) throw new Error("noncanonical encoding");
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
    return value;
  } catch (error) {
    throw cacheError("storage", "corrupt replacement intent", error);
  }
}

/** @param {any} intent @param {Identity} origin @param {import('./board-art-cache-intent.mjs').Evidence} evidence */
export function verifyIntentOwner(intent, origin, { owner, identity }) {
  const observed = validateReplacementIntent(intent, origin, identity);
  if (observed.pid !== owner.pid || observed.token !== owner.token || !sameIdentity(observed.identity, owner.identity))
    throw cacheError("storage", "replacement evidence owner changed");
}

/** @param {any} tx @param {string} target */
export async function openIntentParent(tx, target) {
  const parent = await openCacheParent(tx.root, dirname(target) === "." ? "" : dirname(target), {
    tx,
    hooks: tx.testHooks,
  });
  if ("status" in parent) throw cacheError("storage", "replacement parent is missing");
  return { parent, name: basename(target) };
}

/** @param {import('./board-art-cache-intent.mjs').Markers} markers */
export function readBinding(markers) {
  const bindings = [...markers.keys()].filter((name) => name.startsWith(".cw-binding-"));
  if (!bindings.length) return null;
  const match = BINDING.exec(bindings[0]);
  if (bindings.length !== 1 || !match) throw cacheError("storage", "malformed scratch binding");
  return { dev: match[1], ino: match[2] };
}

/** @param {Identity|null} identity @param {{bytes:number, sha256:string}} digest */
export const replacementState = (identity, { bytes, sha256 }) => ({ status: "present", identity, bytes, sha256 });
