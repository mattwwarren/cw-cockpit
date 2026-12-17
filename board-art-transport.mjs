import { MAX_JSON_BYTES, MAX_PNG_BYTES, parseIndexBytes, parseJsonBytes, safePath } from "./board-art-contract.mjs";

import { isJsonObject } from "./errors.mjs";

export const MAX_TRANSFERS = 4;
const RESPONSE_MS = 15_000;

/** @typedef {{artUrl?:string,fetchImpl?:typeof fetch,timeoutMs?:number}} TransportOptions */
/** @typedef {{status:200,bytes:Buffer}|{status:404|410}} AssetRead */
/** @typedef {{signal?:AbortSignal,current?:()=>boolean}} LiveRequest */
/** @typedef {{state:"queued"|"minting"|"ready"|"failed",reason:string|null}} HomeState */
export const LIVE_FILES = ["metadata.json", "0.png", "1.png", "2.png", "3.png"];
const ALIAS = /^[a-f0-9]{16}$/;
export class LiveRequestSkipped extends Error {}

/** @param {unknown} value @returns {value is string} */
export const isLiveAlias = (value) => typeof value === "string" && ALIAS.test(value);

/** @typedef {{index:import('./board-art-contract.mjs').BoardIndex,indexBytes:Buffer,asset:(path:string)=>Promise<AssetRead>}} IndexRead */

/** @param {unknown} value @returns {string|null} */
export function parseArtOrigin(value) {
  if (typeof value !== "string" || !value) return null;
  const literal = value.endsWith("/") ? value.slice(0, -1) : value;
  if (!/^https?:\/\/[^/?#\\]+$/i.test(literal) || /[@%\s]/.test(literal.slice(literal.indexOf("://") + 3))) return null;
  try {
    const url = new URL(literal);
    if (
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** @param {TransportOptions} [options] */
export function createBoardArtTransport({ artUrl, fetchImpl = fetch, timeoutMs = RESPONSE_MS } = {}) {
  const origin = parseArtOrigin(artUrl);
  let active = 0;
  /** @type {Array<{resolve:()=>void,reject:(reason:Error)=>void,signal?:AbortSignal,onAbort?:()=>void}>} */
  const waiters = [];
  /** @param {AbortSignal|undefined} signal @returns {Promise<void>} */
  function acquire(signal) {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("aborted"));
    if (active < MAX_TRANSFERS) {
      active++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      /** @type {typeof waiters[number]} */
      const waiter = {
        resolve: () => {
          if (waiter.onAbort) signal?.removeEventListener("abort", waiter.onAbort);
          active++;
          resolve();
        },
        reject,
        signal,
      };
      waiter.onAbort = () => {
        const at = waiters.indexOf(waiter);
        if (at >= 0) waiters.splice(at, 1);
        reject(signal?.reason ?? new Error("aborted"));
      };
      if (waiter.onAbort) signal?.addEventListener("abort", waiter.onAbort, { once: true });
      waiters.push(waiter);
    });
  }
  function release() {
    active--;
    while (waiters.length) {
      const next = waiters.shift();
      if (next?.signal?.aborted) {
        next.reject(next.signal.reason ?? new Error("aborted"));
        continue;
      }
      next?.resolve();
      break;
    }
  }
  /**
   * @param {string} path
   * @param {{kind?:"json"|"png", method?:"GET"|"POST", statuses?:number[]} & LiveRequest} options
   * @returns {Promise<{status:number,bytes?:Buffer}>}
   */
  async function request(path, { kind, method = "GET", statuses = [], signal, current } = {}) {
    if (!origin) throw new Error("art disabled");
    await acquire(signal);
    const controller = new AbortController();
    const forwardAbort = () => controller.abort(signal?.reason);
    /** @type {ReturnType<typeof setTimeout>|undefined} */ let timer;
    /** @type {Response|undefined} */ let response;
    /** @type {ReadableStreamDefaultReader<Uint8Array>|undefined} */ let reader;
    try {
      signal?.throwIfAborted();
      if (current && !current()) throw new LiveRequestSkipped();
      signal?.addEventListener("abort", forwardAbort, { once: true });
      const aborted = new Promise((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
      });
      timer = setTimeout(() => controller.abort(new Error("Home request timed out")), timeoutMs);
      const transfer = async () => {
        const received = await fetchImpl(`${origin}${path}`, {
          method,
          credentials: "omit",
          redirect: "error",
          signal: controller.signal,
          headers: { "accept-encoding": "identity" },
        });
        if (controller.signal.aborted) {
          void received.body?.cancel().catch(() => {});
          controller.signal.throwIfAborted();
        }
        response = received;
        if (response.redirected) throw new Error("unexpected Home redirect");
        const { status } = response;
        if (statuses.includes(status)) return { status };
        if (status !== 200 || !kind) throw new Error(`Home status ${status}`);
        const type = response.headers.get("content-type");
        if (!type || !(kind === "json" ? validJsonType(type) : validPngType(type)))
          throw new Error("invalid Home content type");
        const encoding = response.headers.get("content-encoding");
        if (encoding && encoding.toLowerCase() !== "identity") throw new Error("unsupported Home content encoding");
        const limit = kind === "json" ? MAX_JSON_BYTES : MAX_PNG_BYTES;
        const declared = response.headers.get("content-length");
        if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit))
          throw new Error("Home body too large");
        if (!response.body) throw new Error("missing Home response body");
        reader = response.body.getReader();
        /** @type {Buffer[]} */ const chunks = [];
        let size = 0;
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (size > limit) throw new Error("Home body too large");
          if (part.value.byteLength) chunks.push(Buffer.from(part.value));
        }
        if (declared !== null && size !== Number(declared)) throw new Error("incomplete Home response");
        return { status, bytes: Buffer.concat(chunks, size) };
      };
      return await Promise.race([transfer(), aborted]);
    } finally {
      if (reader) {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      } else {
        void response?.body?.cancel().catch(() => {});
      }
      clearTimeout(timer);
      signal?.removeEventListener("abort", forwardAbort);
      release();
    }
  }
  return {
    origin,
    /** @param {AbortSignal} [signal] @returns {Promise<IndexRead>} */
    async index(signal) {
      const result = await request("/v1/board/index.json", { kind: "json", signal });
      if (!result.bytes) throw new Error("Home index status was not successful");
      const index = parseIndexBytes(result.bytes);
      const revision = index.revision;
      const indexed = new Set(index.files.map(({ path }) => path));
      return {
        index,
        indexBytes: result.bytes,
        /** @param {string} path @returns {Promise<AssetRead>} */
        asset: async (path) => {
          if (!safePath(path) || !indexed.has(path)) return Promise.reject(new Error("asset path is not indexed"));
          const kind = path.endsWith(".json") ? "json" : "png";
          const result = await request(`/v1/board/${revision}/${path}`, { kind, statuses: [404, 410], signal });
          if (result.status === 404 || result.status === 410) return { status: result.status };
          if (!result.bytes) throw new Error("missing asset");
          return { status: 200, bytes: result.bytes };
        },
      };
    },
    /** @param {string} alias @param {string} profile @param {LiveRequest} options */
    async mint(alias, profile, options) {
      if (!isLiveAlias(alias) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(profile))
        throw new Error("invalid mint identity or profile");
      const { status } = await request(`/mint/${alias}?profile=${encodeURIComponent(profile)}`, {
        ...options,
        method: "POST",
        statuses: [200, 202, 400, 503],
      });
      return status;
    },
    /** @param {string} alias @param {LiveRequest} options @returns {Promise<HomeState|null>} */
    async familyStatus(alias, options) {
      if (!isLiveAlias(alias)) throw new Error("invalid live alias");
      const { status, bytes } = await request(`/family/${alias}/status`, { ...options, kind: "json", statuses: [404] });
      if (status === 404) return null;
      if (!bytes) throw new Error("missing live status");
      const value = parseJsonBytes(bytes);
      if (!isJsonObject(value)) throw new Error("invalid live status");
      const { state, reason } = value;
      if (
        (state !== "queued" && state !== "minting" && state !== "ready" && state !== "failed") ||
        (reason !== null && typeof reason !== "string")
      )
        throw new Error("invalid live status");
      return { state, reason: typeof reason === "string" ? reason : null };
    },
    /** @param {string} alias @param {string} path @param {LiveRequest} options */
    async familyAsset(alias, path, options) {
      if (!isLiveAlias(alias) || !LIVE_FILES.includes(path)) throw new Error("invalid live asset path");
      const { bytes } = await request(`/family/${alias}/${path}`, {
        ...options,
        kind: path.endsWith(".json") ? "json" : "png",
      });
      if (!bytes) throw new Error("missing live asset");
      return bytes;
    },
  };
}

/** @param {string} value */
function validJsonType(value) {
  return /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(value.trim());
}
/** @param {string} value */
function validPngType(value) {
  return /^image\/png$/i.test(value.trim());
}
