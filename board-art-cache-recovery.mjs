import { constants } from "node:fs";
import { lstat, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  cacheError,
  identityOf,
  openBoardArtParent,
  readBounded,
  sameIdentity,
  validDataPath,
} from "./board-art-cache-fs.mjs";
import { discardUnpublishedIntents, readBinding, readIntent, retireIntent } from "./board-art-cache-intent.mjs";
import { MAX_PACK_BYTES, sha256 } from "./board-art-contract.mjs";
import { errCode } from "./errors.mjs";

/** Read an internal scratch file with strict size and identity checks. @param {string} path @param {number} limit */
async function internalRead(path, limit) {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(limit))
    throw cacheError("storage", "invalid replacement scratch");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = await file.stat({ bigint: true });
    if (st.dev !== before.dev || st.ino !== before.ino) throw cacheError("storage", "scratch identity changed");
    const bytes = Buffer.alloc(Number(st.size));
    let offset = 0;
    while (offset < bytes.length) {
      const result = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    const end = await file.stat({ bigint: true });
    if (offset !== bytes.length || end.dev !== st.dev || end.ino !== st.ino || end.size !== st.size)
      throw cacheError("storage", "scratch changed while reading");
    return { bytes, identity: identityOf(st) };
  } finally {
    await file.close();
  }
}

/** Reconcile one interrupted replacement before callback admission. @param {any} tx */
export async function reconcileBoardArt(tx) {
  await discardUnpublishedIntents(tx.root.path);
  const intent = await readIntent(tx.root.path);
  if (!intent) return;
  const validIdentity = (/** @type {any} */ value) =>
    value && /^(0|[1-9]\d{0,39})$/.test(value.dev) && /^(0|[1-9]\d{0,39})$/.test(value.ino);
  const validOld =
    intent.old?.status === "missing" ||
    (intent.old?.status === "present" &&
      Number.isSafeInteger(intent.old.bytes) &&
      intent.old.bytes >= 0 &&
      intent.old.bytes <= MAX_PACK_BYTES &&
      validIdentity(intent.old.identity) &&
      /^[a-f0-9]{64}$/.test(intent.old.sha256));
  if (
    intent.version !== 1 ||
    !validDataPath(intent.target) ||
    typeof intent.scratch !== "string" ||
    !/^\.cw-scratch-[a-f0-9]{24}$/.test(intent.scratch) ||
    !Number.isSafeInteger(intent.next?.bytes) ||
    intent.next.bytes < 0 ||
    intent.next.bytes > MAX_PACK_BYTES ||
    typeof intent.next?.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(intent.next.sha256) ||
    !validIdentity(intent.parentIdentity) ||
    !validIdentity(intent.claimIdentity) ||
    !validOld ||
    !Number.isSafeInteger(intent.pid) ||
    intent.pid < 1 ||
    typeof intent.token !== "string" ||
    !/^[a-f0-9]{32}$/.test(intent.token)
  )
    throw cacheError("storage", "malformed replacement evidence");
  const parts = intent.target.split("/");
  const name = /** @type {string} */ (parts.pop());
  const parentPath = parts.join("/");
  const parent = await openBoardArtParent(tx, parentPath, { create: false, hooks: tx.testHooks });
  if ("status" in parent || !sameIdentity(parent.identity, intent.parentIdentity))
    throw cacheError("storage", "replacement parent changed");
  try {
    const target = await readBounded(parent, name, MAX_PACK_BYTES);
    const scratchPath = join(parent.path, intent.scratch);
    let scratch;
    try {
      scratch = await internalRead(scratchPath, intent.next.bytes);
    } catch (error) {
      if (errCode(error) !== "ENOENT") throw error;
    }
    const binding = await readBinding(tx.root.path);
    const targetIsNew =
      target.status === "present" &&
      binding &&
      sameIdentity(target.identity, binding) &&
      target.bytes.length === intent.next.bytes &&
      sha256(target.bytes) === intent.next.sha256;
    if (targetIsNew) {
      if (scratch) throw cacheError("storage", "both target and scratch exist after replacement");
      await parent._handle.sync();
      await retireIntent(tx.root.path, tx.testHooks);
      return;
    }
    const targetIsOld =
      intent.old.status === "missing"
        ? target.status === "missing"
        : intent.old.status === "present" &&
          target.status === "present" &&
          sameIdentity(target.identity, intent.old.identity) &&
          target.bytes.length === intent.old.bytes &&
          sha256(target.bytes) === intent.old.sha256;
    if (!targetIsOld) throw cacheError("storage", "replacement target state is ambiguous");
    if (scratch) {
      if (
        !binding ||
        !sameIdentity(scratch.identity, binding) ||
        scratch.bytes.length > intent.next.bytes ||
        (scratch.bytes.length === intent.next.bytes && sha256(scratch.bytes) !== intent.next.sha256)
      )
        throw cacheError("storage", "unbound or invalid replacement scratch");
      await unlink(scratchPath);
      await parent._handle.sync();
      try {
        await lstat(scratchPath);
        throw cacheError("storage", "scratch removal was not durable");
      } catch (error) {
        if (errCode(error) !== "ENOENT") throw error;
      }
    } else if (binding) throw cacheError("storage", "bound replacement scratch is missing");
    await parent._handle.sync();
    await retireIntent(tx.root.path, tx.testHooks);
  } finally {
    await parent.close();
  }
}
