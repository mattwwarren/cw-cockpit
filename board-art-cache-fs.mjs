import { constants } from "node:fs";
import { lstat, mkdir, open, unlink } from "node:fs/promises";
import { dirname, join, parse, sep } from "node:path";
import { MAX_PACK_BYTES, sha256 } from "./board-art-contract.mjs";
import { errCode } from "./errors.mjs";

const DATA_COMPONENT = /^[a-z0-9][a-z0-9._-]{0,254}$/;
const INTERNAL_PREFIX = ".cw-";
/** @typedef {{dev:string,ino:string}} Identity */
/** @typedef {{path:string,cacheRoot:string,identity:Identity,close:()=>Promise<void>,closed:boolean,_handle:import('node:fs/promises').FileHandle,_transaction:boolean,_hooks?:{onBoundary?:(event:any)=>Promise<void>|void}}} ParentHandle */
/** @typedef {Error & {code:string,reason:string,callbackError?:unknown,finalizationError?:Error}} CacheError */
/** @typedef {{status:"present",bytes:Buffer,identity:Identity}|{status:"missing"}} ReadResult */
/** @param {string} part */
const isReserved = (part) => part.startsWith("replacement-");
/** @param {import('node:fs').BigIntStats} stat @returns {Identity} */
const id = (stat) => ({ dev: stat.dev.toString(), ino: stat.ino.toString() });
/** @param {Identity|null|undefined} a @param {Identity|null|undefined} b */
const same = (a, b) => a?.dev === b?.dev && a?.ino === b?.ino;

/** Sync a directory before relying on its entries. @param {string} path */
export async function syncCacheDirectory(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Await an invocation-scoped filesystem barrier. @param {ParentHandle} parent @param {string} phase @param {string} boundary @param {string} target @param {Identity} [identity] */
async function hit(parent, phase, boundary, target, identity = parent.identity) {
  await parent._hooks?.onBoundary?.({ phase, boundary, target, identity, occurrence: 1 });
}

/** @param {unknown} reason @param {string} message @param {unknown} [cause] */
export function cacheError(reason, message, cause) {
  const error = new Error(message, cause === undefined ? undefined : { cause });
  return /** @type {CacheError} */ (Object.assign(error, { code: "BOARD_ART_CACHE_UNAVAILABLE", reason }));
}

/** @param {string} value @param {'path'|'name'|'parent'} [kind] */
export function validDataPath(value, kind = "path") {
  if (typeof value !== "string") return false;
  if (kind === "parent" && value === "") return true;
  const parts = value.split("/");
  if (kind === "name" && parts.length !== 1) return false;
  return parts.every((part) => {
    const match = DATA_COMPONENT.exec(part);
    return match?.[0] === part && !part.endsWith(".") && !isReserved(part);
  });
}

/** @param {string} path */
export function internalName(path) {
  return path.startsWith(INTERNAL_PREFIX) && !path.includes("/");
}

/** @param {string} path @param {import('node:fs').Stats|import('node:fs').BigIntStats} stat @param {boolean} [systemAncestor] @param {boolean} [privateOwner] @param {boolean} [privateMode] */
function assertMode(path, stat, systemAncestor = true, privateOwner = false, privateMode = false) {
  if (!stat.isDirectory()) throw cacheError("storage", `unsafe directory: ${path}`);
  const uid = typeof process.getuid === "function" ? process.getuid() : stat.uid;
  const stickyShared = stat.uid === 0 && (Number(stat.mode) & 0o1000) !== 0 && (Number(stat.mode) & 0o002) !== 0;
  const expectedUid = privateOwner ? uid : stickyShared || (systemAncestor && uid !== 0) ? 0 : uid;
  if (
    stat.uid !== expectedUid ||
    ((Number(stat.mode) & 0o022) !== 0 && !stickyShared) ||
    (privateMode && (Number(stat.mode) & 0o777) !== 0o700)
  )
    throw cacheError("storage", `untrusted directory: ${path}`);
  return stat.uid === 0 && uid !== 0;
}

/** @param {string} path @param {boolean} [privateTree] @param {string} [privateRoot] */
async function verifyDirectory(path, privateTree = false, privateRoot = "") {
  if (!path.startsWith(sep)) throw cacheError("invalid-input", "cache path must be absolute");
  const parts = path.slice(1).split(sep).filter(Boolean);
  let current = parse(path).root;
  let systemAncestor = assertMode(current, await lstat(current), true);
  let privateAfterSticky = false;
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]);
    const st = await lstat(current);
    const privateMode =
      (privateTree && i >= Math.max(0, parts.length - 3)) ||
      (privateRoot !== "" && (current === privateRoot || current.startsWith(privateRoot + sep)));
    systemAncestor = assertMode(
      current,
      st,
      systemAncestor,
      privateAfterSticky || privateMode,
      privateMode || privateAfterSticky,
    );
    privateAfterSticky = st.uid === 0 && (Number(st.mode) & 0o1000) !== 0 && (Number(st.mode) & 0o002) !== 0;
    const h = await open(current, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const opened = await h.stat({ bigint: true });
      const after = await lstat(current, { bigint: true });
      if (opened.dev !== after.dev || opened.ino !== after.ino || !opened.isDirectory())
        throw cacheError("storage", `directory identity changed: ${current}`);
    } finally {
      await h.close();
    }
  }
  return id(await lstat(path, { bigint: true }));
}

/** Create only private cache descendants, syncing each containing directory first. @param {string} path @param {string} privateRoot */
async function ensurePrivateDirectory(path, privateRoot) {
  const parts = path.slice(1).split(sep).filter(Boolean);
  let current = parse(path).root;
  let systemAncestor = assertMode(current, await lstat(current), true);
  let privateAfterSticky = false;
  for (const part of parts) {
    const parent = current;
    current = join(current, part);
    let st;
    let created = false;
    try {
      st = await lstat(current);
    } catch (error) {
      if (errCode(error) !== "ENOENT") throw error;
      const parentHandle = await open(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try {
        await mkdir(current, { mode: 0o700 });
        await parentHandle.sync();
      } finally {
        await parentHandle.close();
      }
      st = await lstat(current);
      systemAncestor = false;
      created = true;
    }
    const privateMode =
      created || privateAfterSticky || current === privateRoot || current.startsWith(privateRoot + sep);
    systemAncestor = assertMode(
      current,
      st,
      systemAncestor,
      created || privateAfterSticky || st.uid === (typeof process.getuid === "function" ? process.getuid() : st.uid),
      privateMode,
    );
    privateAfterSticky = st.uid === 0 && (Number(st.mode) & 0o1000) !== 0 && (Number(st.mode) & 0o002) !== 0;
    const handle = await open(current, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat({ bigint: true });
      const after = await lstat(current, { bigint: true });
      if (opened.dev !== after.dev || opened.ino !== after.ino)
        throw cacheError("storage", "cache directory changed during creation");
    } finally {
      await handle.close();
    }
  }
}

/** @param {ParentHandle} parent */
async function verifyParentHandle(parent) {
  const opened = await parent._handle.stat({ bigint: true });
  const pathIdentity = await verifyDirectory(parent.path, false, parent.cacheRoot);
  if (!same(parent.identity, id(opened)) || !same(parent.identity, pathIdentity))
    throw cacheError("storage", "verified parent identity changed");
}

/** @param {import('./board-art-cache-root.mjs').BoardArtRoot|{root:import('./board-art-cache-root.mjs').BoardArtRoot, active:boolean, register?:(x:()=>Promise<void>)=>void}} owner @param {string} [relativeParent] @param {{create?:boolean,hooks?:{onBoundary?:(event:any)=>Promise<void>|void}}} [options] @returns {Promise<ParentHandle|{status:"missing"}>} */
export async function openBoardArtParent(owner, relativeParent = "", options = {}) {
  const root = "root" in owner ? owner.root : owner;
  const privateRoot = dirname(dirname(root.path));
  const tx = "root" in owner;
  if (!validDataPath(relativeParent, "parent")) throw cacheError("invalid-input", "invalid parent path");
  if (tx && !owner.active) throw cacheError("invalid-input", "transaction is closed");
  const target = relativeParent ? join(root.path, ...relativeParent.split("/")) : root.path;
  try {
    if (options.create && tx) {
      await ensurePrivateDirectory(root.path, privateRoot);
      if (target !== root.path) await ensurePrivateDirectory(target, privateRoot);
    }
    const identity = await verifyDirectory(target, false, privateRoot);
    const handle = await open(target, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const opened = await handle.stat({ bigint: true });
    if (!same(identity, id(opened))) {
      await handle.close();
      throw cacheError("storage", "parent identity changed");
    }
    let closed = false;
    const parent = {
      path: target,
      cacheRoot: privateRoot,
      identity,
      async close() {
        if (!closed) {
          closed = true;
          try {
            await hit(parent, "parent-close", "before-close", target);
          } finally {
            await handle.close();
          }
        }
      },
      get closed() {
        return closed;
      },
      _handle: handle,
      _transaction: tx,
      _hooks: options.hooks,
    };
    if (tx && owner.register) owner.register(() => parent.close());
    return parent;
  } catch (error) {
    if (errCode(error) === "ENOENT") {
      let ancestor = dirname(target);
      let missingComponent = target;
      for (;;) {
        try {
          await lstat(ancestor);
          break;
        } catch (missing) {
          if (errCode(missing) !== "ENOENT" || ancestor === dirname(ancestor))
            throw cacheError("storage", "cannot locate trusted cache ancestor", missing);
          missingComponent = ancestor;
          ancestor = dirname(ancestor);
        }
      }
      try {
        await verifyDirectory(ancestor);
        const ancestorStat = await lstat(ancestor);
        if (
          ancestorStat.uid === 0 &&
          (Number(ancestorStat.mode) & 0o1000) !== 0 &&
          (Number(ancestorStat.mode) & 0o002) !== 0
        )
          throw cacheError("storage", "cannot infer absence directly in shared temporary storage");
        const h = await open(ancestor, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        try {
          const before = await h.stat({ bigint: true });
          await h.sync();
          const after = await lstat(ancestor, { bigint: true });
          const verifiedAgain = await verifyDirectory(ancestor);
          if (before.dev !== after.dev || before.ino !== after.ino || !same(id(before), verifiedAgain))
            throw cacheError("storage", "ancestor changed during absence check");
        } finally {
          await h.close();
        }
        try {
          await lstat(missingComponent);
        } catch (again) {
          if (errCode(again) === "ENOENT") return { status: "missing" };
          throw again;
        }
      } catch (cause) {
        if (errCode(cause) === "BOARD_ART_CACHE_UNAVAILABLE") throw cause;
        throw cacheError("storage", "cannot prove missing cache parent", cause);
      }
    }
    if (errCode(error) === "BOARD_ART_CACHE_UNAVAILABLE") throw error;
    throw cacheError("storage", "cache parent unavailable", error);
  }
}

/** @param {ParentHandle} parent @param {string} name @param {number} maxBytes @returns {Promise<ReadResult>} */
export async function readBounded(parent, name, maxBytes) {
  if (!validDataPath(name, "name") || !Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_PACK_BYTES)
    throw cacheError("invalid-input", "invalid read arguments");
  if (!parent || parent.closed) throw cacheError("invalid-input", "parent is not open");
  await verifyParentHandle(parent);
  const path = join(parent.path, name);
  try {
    const before = await lstat(path, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(maxBytes))
      throw cacheError("storage", "invalid or oversized cache file");
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat({ bigint: true });
      if (opened.dev !== before.dev || opened.ino !== before.ino || !opened.isFile())
        throw cacheError("storage", "file identity changed");
      const bytes = Buffer.alloc(Number(opened.size));
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      const after = await handle.stat({ bigint: true });
      const pathAfter = await lstat(path, { bigint: true });
      if (
        offset !== bytes.length ||
        after.size !== opened.size ||
        after.dev !== opened.dev ||
        after.ino !== opened.ino ||
        pathAfter.dev !== opened.dev ||
        pathAfter.ino !== opened.ino
      )
        throw cacheError("storage", "cache file changed while reading");
      return { status: "present", bytes, identity: id(opened) };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (errCode(error) === "ENOENT") {
      await verifyParentHandle(parent);
      await parent._handle.sync();
      await verifyParentHandle(parent);
      try {
        await lstat(path);
      } catch (again) {
        if (errCode(again) === "ENOENT") return { status: "missing" };
      }
    }
    if (errCode(error) === "BOARD_ART_CACHE_UNAVAILABLE") throw error;
    throw cacheError("storage", "cache read failed", error);
  }
}

/** @param {ParentHandle} parent @param {string} name @param {{parentIdentity:Identity,identity:Identity,content?:{bytes:number,sha256:string}}} expected */
export async function removeDurably(parent, name, expected) {
  const validIdentity = (/** @type {any} */ value) =>
    value && /^(0|[1-9]\d{0,39})$/.test(value.dev) && /^(0|[1-9]\d{0,39})$/.test(value.ino);
  const validContent =
    expected?.content === undefined ||
    (Number.isSafeInteger(expected.content.bytes) &&
      expected.content.bytes >= 0 &&
      expected.content.bytes <= MAX_PACK_BYTES &&
      /^[a-f0-9]{64}$/.test(expected.content.sha256));
  if (
    !validDataPath(name, "name") ||
    !parent?._transaction ||
    !validIdentity(expected?.parentIdentity) ||
    !validIdentity(expected?.identity) ||
    !validContent
  )
    throw cacheError("invalid-input", "invalid removal evidence");
  if (!same(parent.identity, expected.parentIdentity)) throw cacheError("storage", "removal parent changed");
  const path = join(parent.path, name);
  try {
    const current = await readBounded(parent, name, expected.content?.bytes ?? MAX_PACK_BYTES);
    if (
      current.status === "present" &&
      (!same(current.identity, expected.identity) ||
        (expected.content &&
          (current.bytes.length !== expected.content.bytes || sha256(current.bytes) !== expected.content.sha256)))
    )
      throw cacheError("storage", "removal target changed");
    if (current.status === "present") {
      await hit(parent, "durable-removal", "before-unlink", path, current.identity);
      await unlink(path);
      await hit(parent, "durable-removal", "after-unlink", path, current.identity);
    }
    await hit(parent, "durable-removal", "before-parent-sync", parent.path);
    await parent._handle.sync();
    await hit(parent, "durable-removal", "after-parent-sync", parent.path);
    await verifyParentHandle(parent);
    try {
      await lstat(path);
      throw cacheError("storage", "removal did not persist");
    } catch (error) {
      if (errCode(error) !== "ENOENT") throw error;
    }
    await verifyParentHandle(parent);
    return { status: current.status === "present" ? "removed" : "already-absent" };
  } catch (error) {
    if (errCode(error) === "BOARD_ART_CACHE_UNAVAILABLE") throw error;
    throw cacheError("storage", "durable removal failed", error);
  }
}

export { DATA_COMPONENT, id as identityOf, MAX_PACK_BYTES, same as sameIdentity };
