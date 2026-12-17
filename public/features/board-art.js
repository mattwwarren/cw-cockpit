import { bindArtIdentity } from "../lib/board/art-identity.js";
import { FORMS, gaitProfileOf } from "../lib/board/idle.js";
import { createBoardBitmapCache } from "./board-bitmap-cache.js";

const root = "/api/board-art";
const manifestPath = "manifest.json";
const backgroundPath = "background.png";
const MIB = 1024 * 1024;
const hash = /^[0-9a-f]{64}$/;
const familyName = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const assetPath = /^[a-z0-9][a-z0-9_-]{0,63}\/(?:[0-3]\.png|metadata\.json)$/i;
const sizeLimit = (path) => (path.endsWith(".png") ? 4 * MIB : MIB);
const meta = (family) => `${family}/metadata.json`;
const sprite = (family, form) => `${family}/${form}.png`;

function readIndex(value) {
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

function readFamilies(value, files) {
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

async function responseBytes(response, mime, limit, exact) {
  if (
    !response.ok ||
    response.headers.get("content-type")?.split(";")[0].trim() !== mime ||
    Number(response.headers.get("content-length")) > limit ||
    !response.body
  )
    throw new Error("Invalid board art response");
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

function dimensions(bytes, background) {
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

const indexPath = "index.json";

export function createBoardArt({
  query = "",
  fetchArt = globalThis.fetch,
  decode = globalThis.createImageBitmap,
  changed = () => {},
  budget = undefined,
  allowance = undefined,
} = {}) {
  const cache = createBoardBitmapCache({ budget, allowance });
  const jobs = new Map();
  const misses = new Set();
  const pendingRetries = new Map();
  const retried = new Set();
  const metadata = new Map();
  const bindings = new Map();
  let visible = false;
  let disposed = false;
  let index = null;
  let families = null;
  let needs = [];
  let wanted = new Set();

  async function read(path, controller) {
    const isIndex = path === indexPath;
    const length = isIndex ? null : index.files.get(path);
    if (!isIndex && length === undefined) throw new Error("Board art path is not indexed");
    const url = isIndex ? `${root}/${path}` : `${root}/${index.revision}/${path}`;
    const png = path.endsWith(".png");
    const response = await fetchArt(`${url}?${query}`, { signal: controller.signal, redirect: "error" });
    const bytes = await responseBytes(response, png ? "image/png" : "application/json", length ?? MIB, length);
    if (!png) return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return bytes;
  }

  async function load(path, controller, retry) {
    let notify = false;
    let settle = retry?.settle;
    let bitmap;
    let keep = false;
    const releaseClaim = () => {
      settle?.();
      settle = null;
    };
    if (retry) controller.signal.addEventListener("abort", releaseClaim, { once: true });
    try {
      const value = await read(path, controller).finally(() =>
        controller.signal.removeEventListener("abort", releaseClaim),
      );
      if (controller.signal.aborted) return;
      if (path === indexPath) index = readIndex(value);
      else if (path === manifestPath) families = readFamilies(value, index.files);
      else if (path.endsWith(".json")) {
        const mult = value?.size_multiplier;
        metadata.set(path, {
          multiplier: typeof mult === "number" && mult >= 0.75 && mult <= 1.25 ? mult : 1,
          gaits: FORMS.map((form) => {
            const gait = value?.stage_gaits?.[form]?.gait_key;
            return gaitProfileOf(gait) ? gait : null;
          }),
        });
        notify = true;
      } else {
        const { width, height } = dimensions(value, path === backgroundPath);
        const cost = width * height * 4;
        if (retry && retry.cost !== cost) throw new Error("Board PNG dimensions changed on retry");
        settle ??= cache.reserve(path, cost);
        if (!settle) {
          const pending = { cost, settle: null, cancel: null };
          pending.cancel =
            !retried.has(path) &&
            cache.waitForRetiredDecode(path, cost, (grant) => {
              if (grant) pending.settle = grant;
              else {
                pendingRetries.delete(path);
                misses.add(path);
              }
              queueMicrotask(reconcile);
            });
          if (pending.cancel) pendingRetries.set(path, pending);
          else misses.add(path);
          return;
        }
        bitmap = await decode(new Blob([value], { type: "image/png" }));
        if (controller.signal.aborted) return;
        if (bitmap.width !== width || bitmap.height !== height) throw new Error("Board decode dimensions changed");
        keep = wanted.has(path);
        notify = keep;
      }
    } catch {
      if (!controller.signal.aborted) misses.add(path);
    } finally {
      if (retry && !controller.signal.aborted) retried.add(path);
      settle?.(bitmap, keep);
      jobs.delete(path);
      if (visible && !disposed) {
        if (notify) changed();
        reconcile();
      }
    }
  }

  function reconcile() {
    if (!visible || disposed) return;
    const paths = new Set();
    if (!index) paths.add(indexPath);
    else if (!families) paths.add(manifestPath);
    else {
      paths.add(backgroundPath);
      const keys = new Set(needs.map((need) => need.key));
      for (const key of bindings.keys()) if (!keys.has(key)) bindings.delete(key);
      for (const { key, client, ticketId, from, to } of needs) {
        let binding = bindings.get(key);
        if (!binding) {
          binding = {};
          bindings.set(key, binding);
          bindArtIdentity(client, ticketId, families).then(
            (result) => {
              if (disposed || bindings.get(key) !== binding) return;
              Object.assign(binding, result);
              reconcile();
            },
            () => {},
          );
        }
        if (!binding.family) continue;
        paths.add(meta(binding.family));
        paths.add(sprite(binding.family, from));
        paths.add(sprite(binding.family, to));
      }
    }
    wanted = paths;
    cache.retain(paths);
    for (const [path, controller] of jobs) if (!paths.has(path)) controller.abort();
    for (const [path, retry] of pendingRetries) {
      if (paths.has(path)) continue;
      retry.cancel();
      retry.settle?.();
      pendingRetries.delete(path);
    }
    for (const path of paths) {
      if (jobs.size >= 4) break;
      const retry = pendingRetries.get(path);
      if (jobs.has(path) || misses.has(path) || metadata.has(path) || cache.get(path)) continue;
      if (retry && !retry.settle) continue;
      if (retry) pendingRetries.delete(path);
      const controller = new AbortController();
      jobs.set(path, controller);
      void load(path, controller, retry);
    }
  }

  return {
    demand(value) {
      needs = value;
      reconcile();
    },
    setVisible(value) {
      if (disposed || visible === value) return;
      visible = value;
      if (value) reconcile();
      else {
        for (const retry of pendingRetries.values()) retry.cancel();
        for (const controller of jobs.values()) controller.abort();
        for (const retry of pendingRetries.values()) retry.settle?.();
        pendingRetries.clear();
      }
    },
    lookup(key, from, to) {
      const binding = bindings.get(key);
      if (!binding?.family) return null;
      return {
        ...metadata.get(meta(binding.family)),
        idleDigest: binding.idleDigest,
        images: {
          [from]: cache.get(sprite(binding.family, from)),
          [to]: cache.get(sprite(binding.family, to)),
        },
      };
    },
    background: () => cache.get(backgroundPath),
    dispose() {
      this.setVisible(false);
      disposed = true;
      needs = [];
      bindings.clear();
      metadata.clear();
      cache.dispose();
    },
  };
}
