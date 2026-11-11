import { readFile, realpath } from "node:fs/promises";
import { extname, join, sep } from "node:path";

/** @typedef {import("node:http").ServerResponse} ServerResponse */

export const MODULE_ROUTE = /^\/m\/([^/]+)\/(.+)$/;
const MODULE_TYPES = new Map([
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".woff2", "font/woff2"], // the bundled font (public/fonts/), loaded by styles/fonts.css
]);

/**
 * Serves tokenized, realpath-contained JS, CSS and the bundled font from `public/`; relative imports inherit the token.
 * @param {ServerResponse} res
 * @param {string} token
 * @param {string} rawRel
 * @param {string} publicPath
 * @param {(candidate: unknown) => boolean} tokenOk
 */
export async function serveModule(res, token, rawRel, publicPath, tokenOk) {
  if (!tokenOk(token)) {
    res.writeHead(403).end("forbidden");
    return;
  }
  const notFound = () => res.writeHead(404).end("not found");
  let rel;
  try {
    rel = decodeURIComponent(rawRel);
  } catch {
    return notFound();
  }
  const type = MODULE_TYPES.get(extname(rel));
  if (rel.includes("\0") || !type) return notFound();
  try {
    const publicDir = await realpath(publicPath);
    const file = await realpath(join(publicDir, rel));
    if (!file.startsWith(publicDir + sep)) return notFound();
    const body = await readFile(file);
    res.writeHead(200, {
      "content-type": type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
    res.end(body);
  } catch {
    notFound();
  }
}
