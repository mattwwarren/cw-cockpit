import { constants } from "node:fs";
import { lstat, mkdir, open, rmdir, unlink } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import * as cacheRoot from "./board-art-cache-root.mjs";
import { isHash, MAX_PACK_BYTES, sha256 } from "./board-art-contract.mjs";
import { errCode } from "./errors.mjs";

export { cacheError, directoryNames, identityOf, sameIdentity, storageError } from "./board-art-cache-root.mjs";

const { cacheError, directoryNames, existingDirectory, identityOf, sameIdentity, storageError } = cacheRoot;

const DATA_COMPONENT = /^[a-z0-9][a-z0-9._-]{0,254}$/;
const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const FILE_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
/** @typedef {import('./board-art-cache-root.mjs').Identity} Identity */
/** @typedef {{onBoundary?:(event:any)=>Promise<void>|void,beforeRelease?:()=>Promise<void>|void,probePid?:(pid:number)=>void}} Hooks */
/** @typedef {{path:string,identity:Identity,close:()=>Promise<void>,closed:boolean,_handle:import('node:fs/promises').FileHandle,_ancestry:Map<string,Identity>,_privateRoot:string,_tx?:any,_hooks?:Hooks}} ParentHandle */
/** @typedef {{status:"present",bytes:Buffer,identity:Identity}|{status:"missing"}} ReadResult */
/** @typedef {{parentIdentity:Identity,identity:Identity,content?:{bytes:number,sha256:string}}} RemovalEvidence */

/** @param {any} value */
export const validIdentity = (value) =>
  [value?.dev, value?.ino].every((part) => typeof part === "string" && /^(0|[1-9]\d{0,39})$/.exec(part)?.[0] === part);

/** @param {string} value @param {'path'|'name'|'parent'} [kind] */
export function validDataPath(value, kind = "path") {
  if (typeof value !== "string") return false;
  if (kind === "parent" && value === "") return true;
  const parts = value.split("/");
  return (
    (kind !== "name" || parts.length === 1) &&
    parts.every(
      (part) => DATA_COMPONENT.exec(part)?.[0] === part && !part.endsWith(".") && !part.startsWith("replacement-"),
    )
  );
}

/** @param {Hooks|undefined} hooks @param {string} phase @param {string} boundary @param {string} target @param {Identity} [identity] */
export function cacheBoundary(hooks, phase, boundary, target, identity) {
  return hooks?.onBoundary?.({ phase, boundary, target, identity, occurrence: 1 });
}

/** @param {import('node:fs').BigIntStats} stat @param {boolean} privateMode */
function trustedDirectory(stat, privateMode) {
  const uid = BigInt(process.geteuid?.() ?? Number(stat.uid));
  const mode = Number(stat.mode) & 0o7777;
  const shared = stat.uid === 0n && (mode & 0o1002) === 0o1002;
  if (
    !stat.isDirectory() ||
    (privateMode
      ? stat.uid !== uid || mode !== 0o700
      : (stat.uid !== uid && stat.uid !== 0n) || ((mode & 0o022) !== 0 && !shared))
  )
    throw cacheError("storage", "untrusted cache directory");
  return shared;
}

/** @param {string} path @param {Identity} [expected] */
export async function syncCacheDirectory(path, expected) {
  const handle = await open(path, DIR_FLAGS);
  try {
    if (expected) await checkDirectory(path, handle, expected, true);
    await handle.sync();
    if (expected) await checkDirectory(path, handle, expected, true);
  } finally {
    await handle.close();
  }
}

/** @param {string} path @param {ParentHandle['_handle']} handle @param {Identity} expected @param {boolean} privateMode */
async function checkDirectory(path, handle, expected, privateMode) {
  const opened = await handle.stat({ bigint: true });
  const named = await lstat(path, { bigint: true });
  trustedDirectory(opened, privateMode);
  const shared = trustedDirectory(named, privateMode);
  if (!sameIdentity(expected, identityOf(opened)) || !sameIdentity(expected, identityOf(named)))
    throw cacheError("storage", "cache directory identity changed");
  return shared;
}

/** @param {string} path */
async function absent(path) {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    if (errCode(error) === "ENOENT") return true;
    throw error;
  }
}

/** Walk and, when requested, compare every ancestor by identity. @param {string} target @param {string} privateRoot @param {{create?:boolean, expected?:Map<string,Identity>,hooks?:Hooks}} options */
async function walk(target, privateRoot, { create, expected, hooks } = {}) {
  const ancestry = new Map();
  /** @type {string} */
  let path = sep;
  let shared = false;
  let previousPrivate = false;
  /** @type {import('node:fs/promises').FileHandle|undefined} */
  let handle;
  for (const part of ["", ...target.slice(1).split(sep)]) {
    const previous = path;
    const previousIdentity = ancestry.get(previous);
    path = join(path, part);
    const privateMode = shared || path === privateRoot || path.startsWith(privateRoot + sep);
    let stat;
    try {
      if (await absent(path)) {
        if (expected || shared || !handle || !previousIdentity)
          throw cacheError("storage", "cannot establish cache directory absence");
        if (!create) {
          await cacheBoundary(hooks, "parent-absence", "before-sync", previous, previousIdentity);
          await handle.sync();
          await cacheBoundary(hooks, "parent-absence", "after-sync", previous, previousIdentity);
          await walk(previous, privateRoot, { expected: ancestry });
          if (!(await absent(path))) throw cacheError("storage", "missing cache directory changed");
          await walk(previous, privateRoot, { expected: ancestry });
          return null;
        }
        await checkDirectory(previous, handle, previousIdentity, previousPrivate);
        try {
          await mkdir(path, { mode: 0o700 });
        } catch (error) {
          if (errCode(error) !== "EEXIST") throw error;
        }
      }
      stat = await lstat(path, { bigint: true });
      trustedDirectory(stat, privateMode);
      // A prior mkdir may be visible even though its parent was never synced.
      if (create && !shared && handle && previousIdentity) {
        await cacheBoundary(hooks, "parent-creation", "before-parent-sync", previous, previousIdentity);
        await checkDirectory(previous, handle, previousIdentity, previousPrivate);
        await handle.sync();
        await checkDirectory(previous, handle, previousIdentity, previousPrivate);
      }
    } finally {
      await handle?.close();
    }
    const identity = identityOf(stat);
    if (expected && !sameIdentity(identity, expected.get(path)))
      throw cacheError("storage", "cache ancestry identity changed");
    handle = await open(path, DIR_FLAGS);
    try {
      shared = await checkDirectory(path, handle, identity, privateMode);
    } catch (error) {
      await handle.close();
      throw error;
    }
    ancestry.set(path, identity);
    previousPrivate = privateMode;
  }
  await handle?.close();
  if (shared) throw cacheError("storage", "shared directory cannot be a cache parent");
  return ancestry;
}
/** @param {ParentHandle} parent */
export async function verifyParentHandle(parent) {
  await verifyParentPath(parent);
  await checkDirectory(parent.path, parent._handle, parent.identity, true);
}

/** @param {ParentHandle} parent */
export async function verifyParentPath(parent) {
  await walk(parent.path, parent._privateRoot, { expected: parent._ancestry });
}

/** Internal open for already-admitted work and acquisition. @param {import('./board-art-cache-root.mjs').BoardArtRoot} root @param {string} relative @param {{create?:boolean,hooks?:Hooks,tx?:any}} [options] @returns {Promise<ParentHandle|{status:"missing"}>} */
export async function openCacheParent(root, relative, { create, hooks, tx } = {}) {
  if (!root?.path?.startsWith(sep)) throw cacheError("invalid-input", "cache path must be absolute");
  const privateRoot = dirname(dirname(root.path));
  const path = join(root.path, relative);
  try {
    await cacheBoundary(create ? undefined : hooks, "parent-open", "before", path);
    const ancestry = await walk(path, privateRoot, { create, hooks });
    if (!ancestry) {
      if (tx || create) throw cacheError("storage", "transaction parent is missing");
      return { status: "missing" };
    }
    const identity = Object.freeze(/** @type {Identity} */ (ancestry.get(path)));
    const handle = await open(path, DIR_FLAGS);
    let closed = false;
    const parent = {
      path,
      identity,
      _privateRoot: privateRoot,
      _ancestry: ancestry,
      _handle: handle,
      _tx: tx,
      _hooks: hooks,
      get closed() {
        return closed;
      },
      async close() {
        if (closed) return;
        closed = true;
        try {
          await cacheBoundary(create ? undefined : hooks, "parent-close", "before-close", path, identity);
        } finally {
          await handle.close();
        }
      },
    };
    try {
      Object.defineProperty(parent, "identity", { writable: false });
      await verifyParentHandle(parent);
      if (tx && !sameIdentity(ancestry.get(root.path), tx.rootIdentity))
        throw cacheError("storage", "transaction origin identity changed");
      return parent;
    } catch (error) {
      await handle.close();
      throw error;
    }
  } catch (error) {
    throw storageError(error, "cache parent unavailable");
  }
}

/** @param {any} owner @param {string} [relativeParent] @returns {Promise<ParentHandle|{status:"missing"}>} */
export function openBoardArtParent(owner, relativeParent = "") {
  const valid = validDataPath(relativeParent, "parent");
  if (!owner?.admit)
    return valid
      ? openCacheParent(owner, relativeParent)
      : Promise.reject(cacheError("invalid-input", "invalid parent path"));
  return owner.admit(async (/** @type {number} */ index) => {
    if (!valid) throw cacheError("invalid-input", "invalid parent path");
    const parent = await openCacheParent(owner.root, relativeParent, { tx: owner, hooks: owner.testHooks });
    if (!("status" in parent)) owner.closes[index] = parent.close;
    return parent;
  });
}

/** @param {import('node:fs').BigIntStats} stat @param {number} limit */
function checkFile(stat, limit) {
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(limit))
    throw cacheError("storage", "invalid or oversized cache file");
}

/** @param {ParentHandle} parent @param {string} name @param {number} maxBytes @returns {Promise<ReadResult>} */
export function readBounded(parent, name, maxBytes) {
  const read = async () => {
    if (
      !parent ||
      parent.closed ||
      !validDataPath(name, "name") ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 0 ||
      maxBytes > MAX_PACK_BYTES
    )
      throw cacheError("invalid-input", "invalid read arguments");
    return readCacheFile(parent, name, maxBytes);
  };
  return parent?._tx ? parent._tx.admit(read) : read();
}

/** Internal read; callers of scratch must validate its exact internal name. @param {ParentHandle} parent @param {string} name @param {number} limit @returns {Promise<ReadResult>} */
export async function readCacheFile(parent, name, limit) {
  const path = join(parent.path, name);
  try {
    await verifyParentHandle(parent);
    if (await absent(path)) {
      await syncParent(parent);
      if (await absent(path)) {
        await verifyParentHandle(parent);
        return { status: "missing" };
      }
      throw cacheError("storage", "cache file appeared during absence check");
    }
    const before = await lstat(path, { bigint: true });
    checkFile(before, limit);
    await cacheBoundary(parent._hooks, "bounded-read", "before-open", path, identityOf(before));
    const handle = await open(path, FILE_FLAGS);
    try {
      const opened = await handle.stat({ bigint: true });
      checkFile(opened, limit);
      const identity = identityOf(opened);
      if (!sameIdentity(identity, identityOf(before)) || opened.size !== before.size)
        throw cacheError("storage", "cache file changed before read");
      const bytes = Buffer.alloc(Number(opened.size));
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      const probe = await handle.read(Buffer.alloc(1), 0, 1, offset);
      const after = await handle.stat({ bigint: true });
      const named = await lstat(path, { bigint: true });
      for (const stat of [after, named]) {
        checkFile(stat, limit);
        if (
          !sameIdentity(identity, identityOf(stat)) ||
          stat.size !== opened.size ||
          stat.mtimeNs !== opened.mtimeNs ||
          stat.ctimeNs !== opened.ctimeNs
        )
          throw cacheError("storage", "cache file changed while reading");
      }
      if (offset !== bytes.length || probe.bytesRead)
        throw cacheError("storage", "cache file size changed while reading");
      await verifyParentHandle(parent);
      return { status: "present", bytes, identity };
    } finally {
      await handle.close();
    }
  } catch (error) {
    throw storageError(error, "cache read failed");
  }
}

/** @param {ParentHandle} parent @param {string} [phase] */
export async function syncParent(parent, phase = "parent-sync") {
  await cacheBoundary(parent._hooks, phase, "before-parent-sync", parent.path, parent.identity);
  await verifyParentHandle(parent);
  await parent._handle.sync();
  await cacheBoundary(parent._hooks, phase, "after-parent-sync", parent.path, parent.identity);
  await verifyParentHandle(parent);
}

/** @param {ParentHandle} parent @param {string} name @param {RemovalEvidence} expected */
export function removeDurably(parent, name, expected) {
  const content = expected?.content;
  if (
    !parent?._tx ||
    parent.closed ||
    !validDataPath(name, "name") ||
    !validIdentity(expected?.parentIdentity) ||
    !validIdentity(expected?.identity) ||
    (content !== undefined &&
      (!content ||
        !Number.isSafeInteger(content.bytes) ||
        content.bytes < 0 ||
        content.bytes > MAX_PACK_BYTES ||
        !(isHash(content.sha256) && content.sha256.length === 64)))
  )
    return parent?._tx
      ? parent._tx.admit(() => Promise.reject(cacheError("invalid-input", "invalid removal evidence")))
      : Promise.reject(cacheError("invalid-input", "invalid removal evidence"));
  const snapshot = {
    parentIdentity: { ...expected.parentIdentity },
    identity: { ...expected.identity },
    content: content && { ...content },
  };
  return parent._tx.mutate(() => removeCacheFile(parent, name, snapshot, true));
}

/** @param {ParentHandle} parent @param {string} name @param {RemovalEvidence} expected @param {boolean} [callerMutation] @param {()=>Promise<void>} [beforeUnlink] */
export async function removeCacheFile(parent, name, expected, callerMutation = false, beforeUnlink) {
  if (!sameIdentity(parent.identity, expected.parentIdentity)) throw cacheError("storage", "removal parent changed");
  const path = join(parent.path, name);
  const verify = async () => {
    const current = await readCacheFile(parent, name, expected.content?.bytes ?? MAX_PACK_BYTES);
    if (
      current.status === "present" &&
      (!sameIdentity(current.identity, expected.identity) ||
        (expected.content &&
          (current.bytes.length !== expected.content.bytes || sha256(current.bytes) !== expected.content.sha256)))
    )
      throw cacheError("storage", "removal target changed");
    return current;
  };
  try {
    const current = await verify();
    if (current.status === "present") {
      await cacheBoundary(parent._hooks, "durable-removal", "before-unlink", path, current.identity);
      if ((await verify()).status !== "present") throw cacheError("storage", "removal target disappeared");
      if (beforeUnlink) {
        await beforeUnlink();
        await verifyParentHandle(parent);
      }
      const named = await lstat(path, { bigint: true });
      checkFile(named, expected.content?.bytes ?? MAX_PACK_BYTES);
      if (!sameIdentity(expected.identity, identityOf(named))) throw cacheError("storage", "removal target changed");
      if (callerMutation) parent._tx.mutationUncertain = true;
      await unlink(path);
      await cacheBoundary(parent._hooks, "durable-removal", "after-unlink", path, current.identity);
    }
    await syncParent(parent, "durable-removal");
    if (!(await absent(path))) throw cacheError("storage", "removal did not persist");
    await verifyParentHandle(parent);
    if (callerMutation) parent._tx.mutationUncertain = false;
    return { status: current.status === "present" ? "removed" : "already-absent" };
  } catch (error) {
    throw storageError(error, "durable removal failed");
  }
}
/** @param {string} claimsRoot @param {string} path @param {Identity} identity @param {Identity} [record] */
export async function removeAnchorDirectory(claimsRoot, path, identity, record) {
  await syncCacheDirectory(path, identity);
  for (const entry of await directoryNames(path, 1)) {
    if (!/^\.cw-anchor-record-\d+\.[a-f0-9]{32}\.[0-9]{1,40}\.[0-9]{1,40}$/.test(entry))
      throw cacheError("storage", "invalid anchor retirement entry");
    const child = join(path, entry);
    await existingDirectory(child, record);
    await rmdir(child);
  }
  await syncCacheDirectory(path, identity);
  await rmdir(path);
  await syncCacheDirectory(claimsRoot);
}
