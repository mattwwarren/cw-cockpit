import { lstat, opendir, rm } from "node:fs/promises";
import {
  isHash,
  MAX_JSON_BYTES,
  MAX_PNG_BYTES,
  parseJsonBytes,
  sha256,
  validateSidecar,
  verifyBytes,
} from "./board-art-contract.mjs";
import { validatePng } from "./board-art-png.mjs";
import { isLiveAlias, LIVE_FILES } from "./board-art-transport.mjs";
import { isJsonObject } from "./errors.mjs";

const INDEX = "live-index.json";
const QUOTA = 256 * 1024 * 1024;
const MAX_RECORDS = 512;
const MAX_SCAN = 4096;

/** @typedef {NonNullable<ReturnType<typeof import("./board-art-cache.mjs").createBoardArtCache>["disk"]>} Disk */
/** @typedef {import("./board-art-contract.mjs").FileDescriptor} Descriptor */
/** @typedef {{alias:string,fingerprint:string}} Binding */
/** @typedef {{fingerprint:string,files:Descriptor[]}} Family */

/** @param {string} client @param {string} ticketId */
export const requestFingerprint = (client, ticketId) => sha256(Buffer.from(JSON.stringify([client, ticketId]), "utf8"));

/** @param {string} path */
const limit = (path) => (path.endsWith(".json") ? MAX_JSON_BYTES : MAX_PNG_BYTES);

/** @param {string} digest */
const blobName = (digest) => `live-${digest}`;

/** @param {Buffer} bytes @returns {Map<string, Family>} */
function parseIndex(bytes) {
  const value = parseJsonBytes(bytes);
  if (!isJsonObject(value)) throw new Error("invalid live index");
  const records = Object.entries(value);
  if (records.length > MAX_RECORDS) throw new Error("too many live entries");
  /** @type {Map<string, Family>} */ const families = new Map();
  for (const [alias, entry] of records) {
    if (
      !isLiveAlias(alias) ||
      !isJsonObject(entry) ||
      Object.keys(entry).length !== 2 ||
      typeof entry.fingerprint !== "string" ||
      !isHash(entry.fingerprint)
    )
      throw new Error("invalid live binding");
    const descriptors = entry.files;
    if (!Array.isArray(descriptors) || descriptors.length !== LIVE_FILES.length) throw new Error("invalid live files");
    const files = LIVE_FILES.map((path, i) => {
      const file = /** @type {unknown} */ (descriptors[i]);
      if (
        !isJsonObject(file) ||
        Object.keys(file).length !== 3 ||
        file.path !== path ||
        typeof file.sha256 !== "string" ||
        !isHash(file.sha256) ||
        typeof file.bytes !== "number" ||
        !Number.isSafeInteger(file.bytes) ||
        file.bytes <= 0 ||
        file.bytes > limit(path)
      )
        throw new Error("invalid live descriptor");
      return { path, sha256: file.sha256, bytes: file.bytes };
    });
    families.set(alias, { fingerprint: entry.fingerprint, files });
  }
  return families;
}

/** @param {Map<string,Buffer>} assets @returns {Promise<Descriptor[]>} */
async function validateFamily(assets) {
  if (assets.size !== LIVE_FILES.length) throw new Error("incomplete family");
  const budget = { used: 0 };
  /** @type {Descriptor[]} */ const files = [];
  for (const path of LIVE_FILES) {
    const bytes = assets.get(path);
    if (!bytes?.length || bytes.length > limit(path)) throw new Error("invalid live asset length");
    if (path === "metadata.json") {
      if (validateSidecar(parseJsonBytes(bytes)).render_profile !== "board") throw new Error("invalid live profile");
    } else {
      await validatePng(bytes, "sprite", budget);
    }
    files.push({ path, bytes: bytes.length, sha256: sha256(bytes) });
  }
  return files;
}

/** @param {Disk} disk @param {{targetBytes?:number}} [options] */
export function createLiveCache(disk, { targetBytes = QUOTA } = {}) {
  let writes = Promise.resolve();

  async function loadIndex() {
    // An unrelated publication may replace the name while this snapshot is open.
    // A served read checks its own binding and descriptor again against the latest index.
    const item = await disk.read(INDEX, MAX_JSON_BYTES, { atomic: true });
    if (item) {
      try {
        return parseIndex(item.bytes);
      } catch {
        // A corrupt index can be replaced by a verified family.
      }
    }
    return new Map(/** @type {[string,Family][]} */ ([]));
  }

  /** @param {Descriptor} file */
  async function readBlob(file) {
    const item = await disk.read(blobName(file.sha256), file.bytes);
    if (!item) return null;
    try {
      verifyBytes(item.bytes, file);
      return item.bytes;
    } catch {
      return null;
    }
  }

  /** @param {Map<string,Family>} index @param {()=>boolean} [current] */
  const saveIndex = (index, current) =>
    disk.write(INDEX, Buffer.from(JSON.stringify(Object.fromEntries(index))), current);

  /** @param {Map<string,Family>} index @param {()=>ReadonlySet<string>} protectedAliases */
  async function prune(index, protectedAliases) {
    /** @type {Map<string,number>} */ const blobs = new Map();
    let baseBytes = 0;
    let scanned = 0;
    for await (const entry of await opendir(await disk.safePath(""))) {
      if (++scanned > MAX_SCAN) return;
      const { name } = entry;
      const live = name.startsWith("live-") && isHash(name.slice(5));
      if (!entry.isFile() || (!live && !isHash(name) && name !== "index.json" && name !== INDEX)) continue;
      const info = await lstat(await disk.safePath(name)).catch(() => null);
      if (!info?.isFile()) continue;
      if (live) blobs.set(name, info.size);
      else baseBytes += info.size;
    }
    /** @type {Map<string,number>} */ const references = new Map();
    let total = baseBytes;
    for (const entry of index.values()) {
      for (const file of entry.files) {
        const name = blobName(file.sha256);
        if (!references.has(name)) total += blobs.get(name) ?? 0;
        references.set(name, (references.get(name) ?? 0) + 1);
      }
    }
    const keep = protectedAliases();
    /** @type {string[]} */ const evicted = [];
    for (const [alias, entry] of index) {
      if (total <= targetBytes) break;
      if (keep.has(alias)) continue;
      index.delete(alias);
      evicted.push(alias);
      for (const file of entry.files) {
        const name = blobName(file.sha256);
        const count = references.get(name) ?? 0;
        if (count <= 1) {
          references.delete(name);
          total -= blobs.get(name) ?? 0;
        } else {
          references.set(name, count - 1);
        }
      }
    }
    if (evicted.length) {
      const saved = await saveIndex(index, () => {
        const latest = protectedAliases();
        return evicted.every((alias) => !latest.has(alias));
      });
      if (!saved) return;
    }
    for (const name of blobs.keys()) {
      if (!references.has(name)) await rm(await disk.safePath(name), { force: true }).catch(() => {});
    }
  }

  return {
    /** @param {Binding} binding @returns {Promise<"ready"|"conflict"|"miss">} */
    async lookup({ alias, fingerprint }) {
      const record = (await loadIndex()).get(alias);
      if (!record) return "miss";
      if (record.fingerprint !== fingerprint) return "conflict";
      const assets = new Map();
      for (const file of record.files) {
        const bytes = await readBlob(file);
        if (!bytes) return "miss";
        assets.set(file.path, bytes);
      }
      try {
        await validateFamily(assets);
        return "ready";
      } catch {
        return "miss";
      }
    },

    /** @param {Binding} binding @param {string} path */
    async read({ alias, fingerprint }, path) {
      const record = (await loadIndex()).get(alias);
      if (record?.fingerprint !== fingerprint) return null;
      const descriptor = record.files.find((file) => file.path === path);
      if (!descriptor) return null;
      const bytes = await readBlob(descriptor);
      if (!bytes) return null;
      const latest = (await loadIndex()).get(alias);
      return latest?.fingerprint === fingerprint &&
        latest.files.some(
          (file) => file.path === path && file.sha256 === descriptor.sha256 && file.bytes === descriptor.bytes,
        )
        ? bytes
        : null;
    },

    /**
     * @param {Binding} binding
     * @param {Map<string,Buffer>} assets
     * @param {()=>boolean} current
     * @param {()=>ReadonlySet<string>} protectedAliases
     */
    publish({ alias, fingerprint }, assets, current, protectedAliases) {
      const publication = writes.then(async () => {
        if (!isLiveAlias(alias) || !isHash(fingerprint) || !current()) return false;
        const files = await validateFamily(assets);
        const index = await loadIndex();
        const previous = index.get(alias);
        if (previous && previous.fingerprint !== fingerprint) return false;
        if (!previous && index.size >= MAX_RECORDS) {
          const keep = protectedAliases();
          const obsolete = [...index.keys()].find((key) => !keep.has(key));
          if (!obsolete) return false;
          index.delete(obsolete);
        }
        for (const file of files) {
          if (!current()) return false;
          const bytes = assets.get(file.path);
          if (!bytes) throw new Error("missing validated asset");
          if (!(await readBlob(file))) await disk.write(blobName(file.sha256), bytes, current);
        }
        index.set(alias, { fingerprint, files });
        if (!(await saveIndex(index, current))) return false;
        await prune(index, () => new Set([...protectedAliases(), alias])).catch(() => {});
        return current();
      });
      writes = publication.then(
        () => {},
        () => {},
      );
      return publication;
    },
  };
}
