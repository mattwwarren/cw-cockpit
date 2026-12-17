import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join, resolve, sep } from "node:path";
import {
  expectedPaths,
  isHash,
  MAX_JSON_BYTES,
  parseIndexBytes,
  parseJsonBytes,
  sha256,
  validateIndexedManifest,
  validateSidecar,
  verifyBytes,
} from "./board-art-contract.mjs";
import { validatePng } from "./board-art-png.mjs";
import { createBoardArtTransport } from "./board-art-transport.mjs";

/** @typedef {import('./board-art-contract.mjs').BoardIndex} BoardIndex */
/** @typedef {import('./board-art-contract.mjs').FileDescriptor} FileDescriptor */
/** @typedef {import('./board-art-transport.mjs').IndexRead} IndexRead */
const NOFOLLOW = constants.O_NOFOLLOW | constants.O_NONBLOCK;
// With no families, the contract lists just the two fixed paths in sorted order.
const [BACKGROUND_PATH, MANIFEST_PATH] = expectedPaths([]);

/** @param {import('node:fs').Stats} value */
function identity(value) {
  return `${value.dev}:${value.ino}`;
}

/** @param {string} path @param {string} root */
function contained(path, root) {
  return path === root || path.startsWith(`${root}${sep}`);
}

/** @param {string} base @param {string} originHash */
function createDisk(base, originHash) {
  const root = resolve(base, "cw-cockpit", "board-art", originHash);
  /** @param {string} name */
  async function safePath(name) {
    await mkdir(base, { recursive: true, mode: 0o700 });
    const trusted = resolve(base);
    const baseInfo = await lstat(trusted);
    if (!baseInfo.isDirectory() || baseInfo.isSymbolicLink()) throw new Error("unsafe cache base");
    let cursor = trusted;
    for (const part of ["cw-cockpit", "board-art", originHash]) {
      cursor = join(cursor, part);
      try {
        await mkdir(cursor, { mode: 0o700 });
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
      }
      const info = await lstat(cursor);
      if (!info.isDirectory() || info.isSymbolicLink() || !contained(resolve(cursor), trusted))
        throw new Error("unsafe cache directory");
    }
    const file = join(root, name);
    if (!contained(resolve(file), root)) throw new Error("cache path escaped");
    return file;
  }
  /**
   * @param {string} name
   * @param {number} limit
   * @param {{atomic?:boolean}} [options] Allow a snapshot of an atomically replaced file.
   * @returns {Promise<{bytes:Buffer,stat:import('node:fs').Stats}|null>}
   */
  async function read(name, limit, { atomic = false } = {}) {
    let handle;
    try {
      const file = await safePath(name);
      const before = await lstat(file);
      if (!before.isFile() || before.size > limit) return null;
      handle = await open(file, constants.O_RDONLY | NOFOLLOW);
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > limit) return null;
      if (!atomic) {
        const named = await lstat(file);
        if (
          identity(opened) !== identity(before) ||
          identity(named) !== identity(opened) ||
          before.size !== opened.size ||
          named.size !== opened.size
        )
          return null;
      }
      const bytes = Buffer.alloc(opened.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (bytesRead === 0) return null;
        offset += bytesRead;
      }
      const { bytesRead } = await handle.read(Buffer.alloc(1), 0, 1, offset);
      if (bytesRead !== 0 || (await handle.stat()).size !== opened.size) return null;
      return { bytes, stat: opened };
    } catch {
      return null;
    } finally {
      await handle?.close().catch(() => {});
    }
  }
  /** @param {string} name @param {Buffer} bytes @param {()=>boolean} [current] */
  async function write(name, bytes, current) {
    const tempName = `.${name}.${randomUUID()}.tmp`;
    const temp = await safePath(tempName);
    const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);
    try {
      try {
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
      const destination = await safePath(name);
      if (current && !current()) return false;
      await rename(temp, destination);
      return true;
    } finally {
      await safePath(tempName)
        .then((path) => rm(path, { force: true }))
        .catch(() => {});
    }
  }
  return { root, safePath, read, write };
}

/** @param {{artUrl?:string,transport?:Pick<ReturnType<typeof createBoardArtTransport>, 'origin'|'index'>,cacheBase?:string}} [options] */
export function createBoardArtCache({
  artUrl = process.env.COCKPIT_ART_URL,
  transport = createBoardArtTransport({ artUrl }),
  cacheBase,
} = {}) {
  const origin = transport.origin;
  if (!origin)
    return {
      disk: null,
      index: async () => null,
      profiles: async (/** @type {AbortSignal} */ _signal) => null,
      read: async (/** @type {string} */ _revision, /** @type {string} */ _path) => null,
    };
  const base =
    cacheBase ??
    (process.env.XDG_CACHE_HOME && resolve(process.env.XDG_CACHE_HOME) === process.env.XDG_CACHE_HOME
      ? process.env.XDG_CACHE_HOME
      : platform() === "darwin"
        ? join(homedir(), "Library", "Caches")
        : join(homedir(), ".cache"));
  const disk = createDisk(base, sha256(Buffer.from(origin, "utf8")));
  /** @type {BoardIndex|null} */ let snapshot = null;
  /** @type {string[]|null} */ let profiles = null;
  /** @type {{promise:Promise<BoardIndex|null>,controller:AbortController,baseDemand:boolean,liveDemand:number}|null} */
  let refresh = null;
  /** @type {Promise<void>|null} */ let diskLoad = null;

  /** @param {BoardIndex} index @param {IndexRead} [response] @param {AbortSignal} [signal] */
  async function validatePack(index, response, signal) {
    const manifest = index.files.find((file) => file.path === MANIFEST_PATH);
    if (!manifest) throw new Error("manifest is not indexed");
    const budget = { used: 0 };

    /** @param {FileDescriptor} descriptor */
    async function validateFile(descriptor) {
      signal?.throwIfAborted();
      const { path, sha256: digest } = descriptor;
      let cached = (await disk.read(digest, descriptor.bytes))?.bytes;
      if (cached) {
        try {
          verifyBytes(cached, descriptor);
        } catch {
          cached = undefined;
        }
      }
      let bytes = cached;
      if (!bytes && response) {
        const result = await response.asset(path);
        if (result.status !== 200) throw Object.assign(new Error("version lost"), { versionLost: true });
        verifyBytes(result.bytes, descriptor);
        bytes = result.bytes;
      }
      if (!bytes) throw new Error("missing pack file");
      if (descriptor === manifest) families = validateIndexedManifest(bytes, index);
      else if (path.endsWith(".json")) validateSidecar(parseJsonBytes(bytes));
      else await validatePng(bytes, path === BACKGROUND_PATH ? "background" : "sprite", budget);
      if (!cached) await disk.write(digest, bytes);
    }

    /** @type {string[]} */ let families = [];
    await validateFile(manifest);
    for (const descriptor of index.files) {
      if (descriptor !== manifest) await validateFile(descriptor);
    }
    return families;
  }

  async function loadDisk() {
    const item = await disk.read("index.json", MAX_JSON_BYTES);
    if (!item) return;
    try {
      const index = parseIndexBytes(item.bytes);
      profiles = await validatePack(index);
      snapshot = index;
    } catch {
      snapshot = null;
    }
  }

  /** @param {IndexRead} response @param {AbortSignal} signal */
  async function publish(response, signal) {
    let selected = response;
    for (let attempt = 0; attempt < 2; attempt++) {
      const index = parseIndexBytes(selected.indexBytes);
      try {
        const families = await validatePack(index, selected, signal);
        if (!(await disk.write("index.json", selected.indexBytes, () => !signal.aborted))) return null;
        snapshot = index;
        profiles = families;
        try {
          const keep = new Set(index.files.map((file) => file.sha256));
          for (const name of await readdir(disk.root))
            if (isHash(name) && !keep.has(name)) await rm(await disk.safePath(name), { force: true });
        } catch {
          /* opportunistic */
        }
        return index;
      } catch (error) {
        if (/** @type {{versionLost?:boolean}} */ (error).versionLost && attempt === 0) {
          selected = await transport.index(signal);
          continue;
        }
        return null;
      }
    }
    return null;
  }

  function sharedRefresh() {
    if (refresh) return refresh;
    const controller = new AbortController();
    const { signal } = controller;
    const promise = transport
      .index(signal)
      .then((response) => publish(response, signal))
      .catch(() => null)
      .finally(() => {
        if (refresh?.controller === controller) refresh = null;
      });
    refresh = { controller, promise, baseDemand: false, liveDemand: 0 };
    return refresh;
  }

  return {
    disk,
    async index() {
      diskLoad ??= loadDisk();
      await diskLoad;
      const warm = snapshot;
      if (refresh?.controller.signal.aborted) await refresh.promise;
      const flight = sharedRefresh();
      flight.baseDemand = true;
      return structuredClone(warm ?? (await flight.promise));
    },
    /** @param {AbortSignal} signal */
    async profiles(signal) {
      diskLoad ??= loadDisk();
      await diskLoad;
      signal.throwIfAborted();
      if (refresh?.controller.signal.aborted) await refresh.promise;
      signal.throwIfAborted();
      if (!profiles) {
        const flight = sharedRefresh();
        flight.liveDemand++;
        const release = () => {
          flight.liveDemand--;
          if (refresh === flight && !flight.baseDemand && flight.liveDemand === 0) flight.controller.abort();
        };
        /** @type {()=>void} */ let cancel = () => {};
        const cancelled = new Promise((_, reject) => {
          cancel = () => {
            release();
            reject(signal.reason);
          };
          signal.addEventListener("abort", cancel, { once: true });
        });
        try {
          await Promise.race([flight.promise, cancelled]);
        } finally {
          signal.removeEventListener("abort", cancel);
          if (!signal.aborted) release();
        }
        signal.throwIfAborted();
      }
      return profiles?.slice() ?? null;
    },
    /** @param {string} revision @param {string} path */
    async read(revision, path) {
      const current = snapshot;
      if (!current || current.revision !== revision) return null;
      const descriptor = current.files.find((file) => file.path === path);
      if (!descriptor) return null;
      const item = await disk.read(descriptor.sha256, descriptor.bytes);
      if (!item || snapshot?.revision !== revision) return null;
      try {
        verifyBytes(item.bytes, descriptor);
        return item.bytes;
      } catch {
        return null;
      }
    },
  };
}
