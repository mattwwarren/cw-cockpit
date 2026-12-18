import { FORMS, gaitProfileOf } from "./idle.js";

export const manifestPath = "manifest.json";
export const backgroundPath = "background.png";
export const MIB = 1024 * 1024;
const hash = /^[0-9a-f]{64}$/;
const familyName = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const assetPath = /^[a-z0-9][a-z0-9_-]{0,63}\/(?:[0-3]\.png|metadata\.json)$/i;
export const sizeLimit = (path) => (path.endsWith(".png") ? 4 * MIB : MIB);
export const meta = (family) => `${family}/metadata.json`;
export const sprite = (family, form) => `${family}/${form}.png`;

export function readIndex(value) {
  if (
    value?.schema !== 1 ||
    !hash.test(value.revision) ||
    !Array.isArray(value.files) ||
    value.files.length < 7 ||
    value.files.length > 322
  )
    throw new Error("Invalid board art index");
  const files = new Map();
  let total = 0;
  for (const file of value.files) {
    const { path, bytes, sha256 } = file;
    if (
      typeof path !== "string" ||
      (path !== manifestPath && path !== backgroundPath && !assetPath.test(path)) ||
      !Number.isSafeInteger(bytes) ||
      bytes < 1 ||
      bytes > sizeLimit(path) ||
      !hash.test(sha256) ||
      files.has(path)
    )
      throw new Error("Invalid board art descriptor");
    files.set(path, bytes);
    total += bytes;
  }
  if (total > 64 * MIB || !files.has(manifestPath) || !files.has(backgroundPath))
    throw new Error("Invalid board art pack");
  return { revision: value.revision, files };
}

export function readFamilies(value, files) {
  const families = value?.default_families;
  if (
    !Array.isArray(families) ||
    families.length < 1 ||
    families.length > 64 ||
    value.background !== backgroundPath ||
    value.tiers !== FORMS.length ||
    !Array.isArray(value.tier_names) ||
    value.tier_names.join() !== FORMS.join() ||
    families.some((family) => typeof family !== "string" || !familyName.test(family)) ||
    new Set(families.map((family) => family.toLowerCase())).size !== families.length
  )
    throw new Error("Invalid board art manifest");
  if (
    files.size !== families.length * 5 + 2 ||
    families.some((family) => !files.has(meta(family)) || FORMS.some((_, i) => !files.has(sprite(family, i))))
  )
    throw new Error("Invalid board art paths");
  return families;
}

export async function responseBytes(response, mime, limit, exact) {
  if (
    !response.ok ||
    response.headers.get("content-type")?.split(";")[0].trim() !== mime ||
    Number(response.headers.get("content-length")) > limit ||
    !response.body
  ) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Invalid board art response");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("Board art response exceeds limit");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (exact != null && size !== exact) throw new Error("Board art response length changed");
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function dimensions(bytes, background) {
  if (bytes.length < 33) throw new Error("Truncated board PNG");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getBigUint64(0) !== 0x89504e470d0a1a0an || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452)
    throw new Error("Invalid board PNG header");
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (background ? width !== 640 || height !== 360 : !width || !height || width > 256 || height > 256)
    throw new Error("Invalid board PNG dimensions");
  return { width, height };
}

export function normalizeMetadata(value, live = false) {
  const mult = value?.size_multiplier;
  const validMultiplier = typeof mult === "number" && mult >= 0.75 && mult <= 1.25;
  const gaits = FORMS.map((form) => {
    const gait = value?.stage_gaits?.[form]?.gait_key;
    return gaitProfileOf(gait) ? gait : null;
  });
  if (
    live &&
    (value?.render_profile !== "board" ||
      typeof value.generator_version !== "string" ||
      !value.generator_version.length ||
      !validMultiplier ||
      Object.keys(value).length !== 4 ||
      !value.stage_gaits ||
      Object.keys(value.stage_gaits).length !== FORMS.length ||
      !FORMS.every(
        (form, i) =>
          gaits[i] &&
          Object.keys(value.stage_gaits[form]).length === 2 &&
          typeof value.stage_gaits[form].gait === "string" &&
          value.stage_gaits[form].gait.trim(),
      ))
  )
    throw new Error("Invalid live art metadata");
  return { multiplier: validMultiplier ? mult : 1, gaits };
}
