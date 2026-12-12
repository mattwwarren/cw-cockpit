import { MAX_JSON_BYTES, MAX_PNG_BYTES, parseIndexBytes, safePath } from "./board-art-contract.mjs";

const MAX_TRANSFERS = 4;
const RESPONSE_MS = 15_000;

/** @typedef {{artUrl?:string,fetchImpl?:typeof fetch,timeoutMs?:number}} TransportOptions */
/** @typedef {{status:200,bytes:Buffer}|{status:404|410}} AssetRead */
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
  /** @param {string} path @param {'json'|'png'} mediaKind @param {boolean} assetRoute @param {AbortSignal|undefined} attemptSignal @returns {Promise<{status:200,bytes:Buffer}|{status:404|410}>} */
  async function request(path, mediaKind, assetRoute, attemptSignal) {
    if (!origin) throw new Error("art disabled");
    if (path !== "/v1/board/index.json") {
      const match = /^\/v1\/board\/[a-f0-9]{64}\/(.+)$/.exec(path);
      if (!match || !safePath(match[1])) throw new Error("invalid Home route");
    }
    await acquire(attemptSignal);
    if (attemptSignal?.aborted) {
      release();
      throw attemptSignal.reason ?? new Error("aborted");
    }
    const controller = new AbortController();
    const forwardAbort = () => controller.abort(attemptSignal?.reason ?? new Error("aborted"));
    attemptSignal?.addEventListener("abort", forwardAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error("Home request timed out")), timeoutMs);
    /** @type {Response|null} */ let response = null;
    /** @type {ReadableStreamDefaultReader<Uint8Array>|null} */ let reader = null;
    try {
      response = await fetchImpl(`${origin}${path}`, {
        method: "GET",
        redirect: "error",
        signal: controller.signal,
        headers: { "accept-encoding": "identity" },
      });
      if (assetRoute && (response.status === 404 || response.status === 410)) {
        try {
          await response.body?.cancel();
        } catch {
          /* preserve version-loss status */
        }
        return { status: response.status };
      }
      if (response.status !== 200) throw new Error(`Home status ${response.status}`);
      const type = response.headers.get("content-type");
      if (!type || !(mediaKind === "json" ? validJsonType(type) : validPngType(type)))
        throw new Error("invalid Home content type");
      const encoding = response.headers.get("content-encoding");
      if (encoding && encoding.toLowerCase() !== "identity") throw new Error("unsupported Home content encoding");
      const limit = mediaKind === "json" ? MAX_JSON_BYTES : MAX_PNG_BYTES;
      const declared = response.headers.get("content-length");
      if (
        declared !== null &&
        (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)) || Number(declared) > limit)
      )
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
        chunks.push(Buffer.from(part.value));
      }
      return { status: 200, bytes: Buffer.concat(chunks) };
    } catch (error) {
      try {
        if (reader) await reader.cancel();
        else await response?.body?.cancel();
      } catch {
        /* keep primary error */
      }
      throw error;
    } finally {
      reader?.releaseLock();
      clearTimeout(timer);
      attemptSignal?.removeEventListener("abort", forwardAbort);
      release();
    }
  }
  return {
    origin,
    /** @param {AbortSignal} [signal] @returns {Promise<IndexRead>} */
    async index(signal) {
      const result = await request("/v1/board/index.json", "json", false, signal);
      if (result.status !== 200) throw new Error("Home index status was not successful");
      const index = parseIndexBytes(result.bytes);
      const revision = index.revision;
      const indexed = new Set(index.files.map(({ path }) => path));
      return {
        index,
        indexBytes: result.bytes,
        /** @param {string} path @returns {Promise<AssetRead>} */
        asset: (path) => {
          if (!safePath(path) || !indexed.has(path)) return Promise.reject(new Error("asset path is not indexed"));
          const kind = path.endsWith(".json") ? "json" : "png";
          return /** @type {Promise<AssetRead>} */ (request(`/v1/board/${revision}/${path}`, kind, true, signal));
        },
      };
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
