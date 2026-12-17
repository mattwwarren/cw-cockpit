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
  const root = join(base, "cw-cockpit", "board-art", originHash);
  /** @param {string} name */
  async function safePath(name) {
    await mkdir(base, { recursive: true, mode: 0o700 });
    const trusted = resolve(base);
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
  /** @param {string} name @param {number} limit @returns {Promise<{bytes:Buffer,stat:import('node:fs').Stats}|null>} */
  async function read(name, limit) {
    let handle;
    try {
      const file = await safePath(name);
      const before = await lstat(file);
      if (!before.isFile() || before.isSymbolicLink() || before.size > limit) return null;
      handle = await open(file, constants.O_RDONLY | NOFOLLOW);
      const opened = await handle.stat();
      const named = await lstat(file);
      if (
        !opened.isFile() ||
        identity(opened) !== identity(before) ||
        identity(named) !== identity(opened) ||
        opened.size > limit ||
        before.size !== opened.size ||
        named.size !== opened.size
      )
        return null;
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
  return { root, safePath, read };
}

/** @param {{artUrl?:string,transport?:ReturnType<typeof createBoardArtTransport>,cacheBase?:string}} [options]
 * @returns {{index:()=>Promise<BoardIndex|null>,read:(revision:string,path:string)=>Promise<Buffer|null>}} */
export function createBoardArtCache({
  artUrl = process.env.COCKPIT_ART_URL,
  transport = createBoardArtTransport({ artUrl }),
  cacheBase,
} = {}) {
  const origin = transport.origin;
  if (!origin) return { index: async () => null, read: async () => null };
  const base =
    cacheBase ??
    (process.env.XDG_CACHE_HOME && resolve(process.env.XDG_CACHE_HOME) === process.env.XDG_CACHE_HOME
      ? process.env.XDG_CACHE_HOME
      : platform() === "darwin"
        ? join(homedir(), "Library", "Caches")
        : join(homedir(), ".cache"));
  const disk = createDisk(base, sha256(Buffer.from(origin, "utf8")));
  /** @type {BoardIndex|null} */ let snapshot = null;
  /** @type {Promise<BoardIndex|null>|null} */ let refresh = null;
  /** @type {Promise<void>|null} */ let diskLoad = null;

  /** @param {BoardIndex} index @param {(path:string)=>Promise<Buffer|null>} get */
  async function validatePack(index, get) {
    const manifest = index.files.find((file) => file.path === MANIFEST_PATH);
    if (!manifest) throw new Error("manifest is not indexed");
    const manifestBytes = await get(manifest.path);
    if (!manifestBytes) throw new Error("missing manifest");
    validateIndexedManifest(manifestBytes, index);

    const budget = { used: 0 };
    for (const descriptor of index.files) {
      if (descriptor === manifest) continue;
      const bytes = await get(descriptor.path);
      if (!bytes) throw new Error("missing pack file");
      if (descriptor.path.endsWith(".json")) validateSidecar(parseJsonBytes(bytes));
      else await validatePng(bytes, descriptor.path === BACKGROUND_PATH ? "background" : "sprite", budget);
    }
  }

  async function loadDisk() {
    const item = await disk.read("index.json", MAX_JSON_BYTES);
    if (!item) return;
    try {
      const index = parseIndexBytes(item.bytes);
      await validatePack(index, async (path) => {
        const file = index.files.find((entry) => entry.path === path);
        const blob = file && (await disk.read(file.sha256, file.bytes));
        if (!blob) return null;
        verifyBytes(blob.bytes, file);
        return blob.bytes;
      });
      snapshot = index;
    } catch {
      snapshot = null;
    }
  }

  /** @param {Awaited<ReturnType<typeof transport.index>>} response */
  async function publish(response) {
    let selected = response;
    for (let attempt = 0; attempt < 2; attempt++) {
      const index = parseIndexBytes(selected.indexBytes);
      const tempNames = [];
      const data = new Map();
      try {
        await validatePack(index, async (path) => {
          const descriptor = index.files.find((entry) => entry.path === path);
          if (!descriptor) return null;
          let bytes = (await disk.read(descriptor.sha256, descriptor.bytes))?.bytes;
          if (bytes) {
            try {
              verifyBytes(bytes, descriptor);
            } catch {
              bytes = undefined;
            }
          }
          if (!bytes) {
            const result = await selected.asset(path);
            if (result.status !== 200) throw Object.assign(new Error("version lost"), { versionLost: true });
            bytes = result.bytes;
          }
          if (!bytes) throw new Error("asset response did not include bytes");
          verifyBytes(bytes, descriptor);
          data.set(descriptor.sha256, bytes);
          return bytes;
        });
        for (const [digest, bytes] of data) {
          const target = await disk.safePath(digest);
          const temp = await disk.safePath(`.${digest}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`);
          tempNames.push(temp);
          const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);
          try {
            await handle.writeFile(bytes);
          } finally {
            await handle.close();
          }
          await rename(temp, target);
        }
        const indexTemp = await disk.safePath(`.index.${process.pid}.tmp`);
        tempNames.push(indexTemp);
        const handle = await open(
          indexTemp,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW,
          0o600,
        );
        try {
          await handle.writeFile(selected.indexBytes);
        } finally {
          await handle.close();
        }
        await rename(indexTemp, await disk.safePath("index.json"));
        snapshot = index;
        try {
          const keep = new Set(index.files.map((file) => file.sha256));
          for (const name of await readdir(disk.root))
            if (isHash(name) && !keep.has(name)) await rm(await disk.safePath(name), { force: true });
        } catch {
          /* opportunistic */
        }
        return index;
      } catch (error) {
        await Promise.all(tempNames.map((name) => rm(name, { force: true }).catch(() => {})));
        if (/** @type {{versionLost?:boolean}} */ (error).versionLost && attempt === 0) {
          selected = await transport.index();
          continue;
        }
        return null;
      }
    }
    return null;
  }

  return {
    async index() {
      diskLoad ??= loadDisk();
      await diskLoad;
      const warm = snapshot;
      if (!refresh)
        refresh = transport
          .index()
          .then(publish)
          .catch(() => null)
          .finally(() => {
            refresh = null;
          });
      if (warm) return structuredClone(warm);
      return structuredClone(await refresh);
    },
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
