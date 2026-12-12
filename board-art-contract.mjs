import { createHash } from "node:crypto";
import { isJsonObject } from "./errors.mjs";

export const MAX_FAMILIES = 64;
export const MAX_JSON_BYTES = 1024 * 1024;
export const MAX_PNG_BYTES = 4 * 1024 * 1024;
export const MAX_PACK_BYTES = 64 * 1024 * 1024;
export const MAX_PIXELS = 20_000_000;
export const MAX_FILES = 322;
const FAMILY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const HASH_RE = /^[a-f0-9]{64}$/;
const STAGES = ["rookie", "champion", "ultimate", "mega"];
const GAITS = new Set([
  "quadruped",
  "biped",
  "serpentine",
  "avian",
  "aquatic",
  "insectoid",
  "compact_dragon",
  "grub",
  "hatchling",
  "fry",
]);
const PALETTE = new Set(["bg", "band_near", "band_far", "dot_near", "dot_far", "grid", "horizon", "label", "vignette"]);

/** @typedef {{path:string,bytes:number,sha256:string}} FileDescriptor */
/** @typedef {{schema:1,revision:string,files:FileDescriptor[]}} BoardIndex */
/** @typedef {Record<string,unknown>} JsonObject */

/** @param {Buffer} bytes @returns {string} */
export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** @param {Buffer} bytes @param {number} [limit] @returns {unknown} */
export function parseJsonBytes(bytes, limit = MAX_JSON_BYTES) {
  if (!Buffer.isBuffer(bytes) || bytes.length > limit) throw new Error("JSON size limit");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return JSON.parse(text);
}

/** @param {FileDescriptor[]} files @returns {string} */
export function computeRevision(files) {
  const lines = files.map(({ path, bytes, sha256: hash }) => `${path}\t${bytes}\t${hash}\n`).join("");
  return sha256(Buffer.from(lines, "utf8"));
}

/** @param {unknown} value @param {string|null} [expectedRevision] @returns {BoardIndex} */
export function validateIndex(value, expectedRevision = null) {
  if (!isJsonObject(value) || !exactKeys(value, ["schema", "revision", "files"]))
    throw new Error("invalid index shape");
  if (
    value.schema !== 1 ||
    !isHash(value.revision) ||
    (expectedRevision !== null && value.revision !== expectedRevision)
  )
    throw new Error("invalid index revision");
  if (!Array.isArray(value.files) || value.files.length < 7 || value.files.length > MAX_FILES)
    throw new Error("invalid file list");
  let previous = "";
  let total = 0;
  for (const file of value.files) {
    if (!isJsonObject(file) || !exactKeys(file, ["path", "bytes", "sha256"])) throw new Error("invalid descriptor");
    const descriptor = /** @type {FileDescriptor} */ (file);
    if (typeof descriptor.path !== "string" || !safePath(descriptor.path) || descriptor.path <= previous)
      throw new Error("unsorted or unsafe path");
    if (!Number.isSafeInteger(descriptor.bytes) || descriptor.bytes <= 0 || !isHash(descriptor.sha256))
      throw new Error("invalid descriptor values");
    if (!safePath(descriptor.path)) throw new Error("unsafe asset path");
    const json = descriptor.path.endsWith(".json");
    if (descriptor.bytes > (json ? MAX_JSON_BYTES : MAX_PNG_BYTES)) throw new Error("file size limit");
    previous = descriptor.path;
    total += descriptor.bytes;
  }
  if (total > MAX_PACK_BYTES || computeRevision(value.files) !== value.revision)
    throw new Error("revision digest mismatch");
  return /** @type {BoardIndex} */ (value);
}

/** @param {Buffer} bytes @param {string|null} [expectedRevision] @returns {BoardIndex} */
export function parseIndexBytes(bytes, expectedRevision = null) {
  return validateIndex(parseJsonBytes(bytes), expectedRevision);
}

/** @param {Buffer} bytes @param {FileDescriptor} descriptor */
export function verifyBytes(bytes, descriptor) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== descriptor.bytes || sha256(bytes) !== descriptor.sha256)
    throw new Error("asset digest mismatch");
}

/** @param {Buffer} bytes @param {BoardIndex} index @returns {string[]} */
export function validateIndexedManifest(bytes, index) {
  const descriptor = index.files.find((file) => file.path === "manifest.json");
  if (!descriptor) throw new Error("manifest is not indexed");
  verifyBytes(bytes, descriptor);
  const families = validateManifest(parseJsonBytes(bytes));
  const expected = expectedPaths(families);
  if (expected.length !== index.files.length || expected.some((path, i) => path !== index.files[i].path))
    throw new Error("manifest membership mismatch");
  return families;
}

/** @param {unknown} value @returns {string[]} */
export function validateManifest(value) {
  if (!isJsonObject(value)) throw new Error("invalid manifest");
  const keys = ["name", "tiers", "tier_names", "background", "default_families"];
  if (!exactKeys(value, value.palette === undefined ? keys : [...keys, "palette"]))
    throw new Error("invalid manifest keys");
  if (
    typeof value.name !== "string" ||
    !value.name.trim() ||
    value.tiers !== 4 ||
    !Array.isArray(value.tier_names) ||
    JSON.stringify(value.tier_names) !== JSON.stringify(STAGES) ||
    value.background !== "background.png" ||
    !Array.isArray(value.default_families) ||
    value.default_families.length < 1 ||
    value.default_families.length > MAX_FAMILIES
  )
    throw new Error("invalid manifest fields");
  const folded = new Set();
  for (const family of /** @type {unknown[]} */ (value.default_families)) {
    if (typeof family !== "string" || !FAMILY_RE.test(family) || folded.has(family.toLowerCase()))
      throw new Error("invalid family");
    folded.add(family.toLowerCase());
  }
  if (value.palette !== undefined) {
    if (!isJsonObject(value.palette)) throw new Error("invalid palette");
    for (const [key, color] of Object.entries(value.palette))
      if (!PALETTE.has(key) || typeof color !== "string" || !/^#[\da-fA-F]{6}$/.test(color))
        throw new Error("invalid palette value");
  }
  return value.default_families;
}

/** @param {unknown} value @returns {JsonObject} */
export function validateSidecar(value) {
  if (
    !isJsonObject(value) ||
    Object.keys(value).some(
      (key) => !["generator_version", "render_profile", "stage_gaits", "size_multiplier"].includes(key),
    )
  )
    throw new Error("invalid sidecar keys");
  if (
    value.generator_version !== undefined &&
    (typeof value.generator_version !== "string" || value.generator_version.length === 0)
  )
    throw new Error("invalid generator version");
  if (
    value.size_multiplier !== undefined &&
    (typeof value.size_multiplier !== "number" ||
      !Number.isFinite(value.size_multiplier) ||
      value.size_multiplier < 0.75 ||
      value.size_multiplier > 1.25)
  )
    throw new Error("invalid size multiplier");
  if (value.stage_gaits !== undefined) {
    if (!isJsonObject(value.stage_gaits) || !exactKeys(value.stage_gaits, STAGES))
      throw new Error("invalid stage gaits");
    for (const gait of Object.values(value.stage_gaits)) {
      if (
        !isJsonObject(gait) ||
        !exactKeys(gait, ["gait_key", "gait"]) ||
        typeof gait.gait_key !== "string" ||
        !GAITS.has(gait.gait_key) ||
        typeof gait.gait !== "string" ||
        !gait.gait.trim()
      )
        throw new Error("invalid gait");
    }
  }
  if (value.render_profile !== undefined) {
    if (
      value.render_profile !== "board" ||
      !["generator_version", "stage_gaits", "size_multiplier"].every((key) => value[key] !== undefined)
    )
      throw new Error("incomplete board metadata");
  }
  return value;
}

/** @param {string[]} families @returns {string[]} */
export function expectedPaths(families) {
  const paths = ["background.png", "manifest.json"];
  for (const family of families) {
    paths.push(`${family}/metadata.json`);
    for (let stage = 0; stage < 4; stage++) paths.push(`${family}/${stage}.png`);
  }
  return paths.sort();
}

/** @param {string} path */
export function safePath(path) {
  if (path === "manifest.json" || path === "background.png") return true;
  const match = /^([A-Za-z0-9][A-Za-z0-9_-]{0,63})\/(metadata\.json|[0-3]\.png)$/.exec(path);
  return Boolean(match);
}

/** @param {unknown} value */
export function isHash(value) {
  return typeof value === "string" && HASH_RE.test(value);
}

/** @param {JsonObject} value @param {string[]} keys */
function exactKeys(value, keys) {
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, index) => key === [...keys].sort()[index]);
}
