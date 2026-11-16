// Reads one previewable file from inside the workspace root and renders it. Containment is checked
// on every call, nothing is cached, and the file is re-read each time it is asked for.
//
// Containment follows resolveInRoot (launcher.mjs): realpath the root, realpath the file, then
// require the real path to sit under the real root. resolveInRoot takes only relative paths and
// requires a directory, so it cannot be reused for an absolute file path. The extension is
// checked twice: on the request string (cheap), and again on the symlink-resolved path, so an
// in-root symlink to a non-previewable file (for example `x.md -> .env`) is refused.

import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { RequestError } from "./launcher.mjs";
import { renderPreview } from "./preview-render.mjs";
import { PREVIEW_CODES } from "./public/lib/kinds.js";

export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

/** @type {Record<string, string>} */
const KIND_BY_EXTENSION = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".html": "html",
  ".htm": "html",
};

/** @type {Record<string, number>} typed codes and their HTTP status */
const STATUS_BY_CODE = {
  [PREVIEW_CODES.BAD_PATH]: 400,
  [PREVIEW_CODES.UNSUPPORTED]: 415,
  [PREVIEW_CODES.NOT_FOUND]: 404,
  [PREVIEW_CODES.OUTSIDE_ROOT]: 403,
  [PREVIEW_CODES.TOO_LARGE]: 413,
  [PREVIEW_CODES.LAN_DISABLED]: 403,
};

export const PREVIEW_ERROR_CODES = Object.keys(STATUS_BY_CODE);

/** A refusal with a typed code. Any other error reaching the API is a transport-level failure. */
export class PreviewError extends RequestError {
  /**
   * @param {keyof typeof STATUS_BY_CODE} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message, STATUS_BY_CODE[code]);
    this.code = code;
  }
}

/** @param {unknown} e */
const isMissing = (e) =>
  /** @type {{ code?: string }} */ (e).code === "ENOENT" || /** @type {{ code?: string }} */ (e).code === "ENOTDIR";

const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const FILE_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW;

/**
 * Open a canonical path by walking from an already-resolved workspace root. Each component is
 * opened relative to the preceding directory descriptor and refuses symlinks, so a concurrent
 * replacement cannot redirect the read through an ancestor outside the workspace.
 * @param {string} realRoot
 * @param {string} real
 */
async function openTrustedFile(realRoot, real) {
  const parts = relative(realRoot, real).split(sep).filter(Boolean);
  if (!parts.length || parts.some((part) => part === ".."))
    throw new PreviewError(PREVIEW_CODES.OUTSIDE_ROOT, "path is outside the workspace root");
  const fileName = parts[parts.length - 1];

  let directory = await open(realRoot, DIRECTORY_FLAGS);
  try {
    for (const part of parts.slice(0, -1)) {
      const next = await open(join("/proc/self/fd", String(directory.fd), part), DIRECTORY_FLAGS);
      await directory.close();
      directory = next;
    }
    const file = await open(join("/proc/self/fd", String(directory.fd), fileName), FILE_FLAGS);
    await directory.close();
    return file;
  } catch (e) {
    await directory.close().catch(() => {});
    throw e;
  }
}

/** @param {unknown} path */
function checkRequestPath(path) {
  if (typeof path !== "string" || path === "") throw new PreviewError(PREVIEW_CODES.BAD_PATH, "path is required");
  if (path.includes("\0")) throw new PreviewError(PREVIEW_CODES.BAD_PATH, "path contains a NUL byte");
  if (!isAbsolute(path)) throw new PreviewError(PREVIEW_CODES.BAD_PATH, "path must be absolute");
  if (!KIND_BY_EXTENSION[extname(path).toLowerCase()])
    throw new PreviewError(PREVIEW_CODES.UNSUPPORTED, "only .md, .markdown, .html and .htm files can be previewed");
}

/**
 * Resolve a request path to a real file inside the root, and the renderer kind for it.
 * @param {string} root
 * @param {unknown} path
 * @returns {Promise<{ real: string, realRoot: string, kind: string }>}
 */
export async function resolvePreviewFile(root, path) {
  checkRequestPath(path);
  const requested = /** @type {string} */ (path);
  let realRoot;
  try {
    realRoot = await realpath(root);
  } catch (e) {
    if (isMissing(e)) throw new PreviewError(PREVIEW_CODES.NOT_FOUND, `workspace root ${root} does not exist`);
    throw e;
  }
  let real;
  try {
    real = await realpath(requested);
  } catch (e) {
    if (isMissing(e)) throw new PreviewError(PREVIEW_CODES.NOT_FOUND, "file not found");
    throw e;
  }
  if (!real.startsWith(realRoot + sep))
    throw new PreviewError(PREVIEW_CODES.OUTSIDE_ROOT, "path is outside the workspace root");
  const kind = KIND_BY_EXTENSION[extname(real).toLowerCase()];
  if (!kind) throw new PreviewError(PREVIEW_CODES.UNSUPPORTED, "the resolved file is not a previewable type");
  const handle = await openTrustedFile(realRoot, real);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new PreviewError(PREVIEW_CODES.NOT_FOUND, "file not found");
    return { real, realRoot, kind };
  } finally {
    await handle.close();
  }
}

/**
 * Read and render one preview. An unchanged etag returns {unchanged, etag} without rendering.
 * @param {{ root: string, path: unknown, etag?: string }} args
 * @returns {Promise<{ html: string, etag: string, mtimeMs: number, size: number } | { unchanged: true, etag: string }>}
 */
export async function readPreview({ root, path, etag }) {
  const { realRoot, kind, real } = await resolvePreviewFile(root, path);
  const handle = await openTrustedFile(realRoot, real);
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) throw new PreviewError(PREVIEW_CODES.NOT_FOUND, "file not found");
    if (opened.size > MAX_PREVIEW_BYTES) throw new PreviewError(PREVIEW_CODES.TOO_LARGE, "file is larger than 2 MB");
    const tag = `${opened.mtimeMs}-${opened.size}`;
    if (etag && etag === tag) return { unchanged: true, etag: tag };
    const text = await handle.readFile("utf8");
    if (Buffer.byteLength(text, "utf8") > MAX_PREVIEW_BYTES)
      throw new PreviewError(PREVIEW_CODES.TOO_LARGE, "file is larger than 2 MB");
    return { html: renderPreview(kind, text), etag: tag, mtimeMs: opened.mtimeMs, size: opened.size };
  } finally {
    await handle.close();
  }
}
