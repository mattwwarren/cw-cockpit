import { readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, join, sep } from "node:path";

/** @typedef {import("node:http").ServerResponse} ServerResponse */

const require = createRequire(import.meta.url);
const JS = "text/javascript; charset=utf-8";

/**
 * The fixed, untokenized routes: the page and the xterm.js UMD bundles (index.html loads them as
 * script tags). Each value is [absolute path, content type].
 *
 * A dependency file is found through Node's own resolution so it works wherever the package
 * manager put it: pnpm nests dependencies under this directory, but an npm/npx/global install
 * hoists them NEXT TO this package, where a fixed `node_modules/...` path would 404.
 * @param {string} appDir  the directory holding public/
 * @returns {Record<string, [path: string, contentType: string] | undefined>}
 */
export function staticFiles(appDir) {
  /** @param {string} pkg @param {string} rel */
  const vendorFile = (pkg, rel) => join(dirname(require.resolve(`${pkg}/package.json`)), rel);
  return {
    "/": [join(appDir, "public/index.html"), "text/html; charset=utf-8"],
    "/vendor/xterm.js": [vendorFile("@xterm/xterm", "lib/xterm.js"), JS],
    "/vendor/xterm.css": [vendorFile("@xterm/xterm", "css/xterm.css"), "text/css; charset=utf-8"],
    "/vendor/addon-fit.js": [vendorFile("@xterm/addon-fit", "lib/addon-fit.js"), JS],
    "/vendor/addon-webgl.js": [vendorFile("@xterm/addon-webgl", "lib/addon-webgl.js"), JS],
    "/vendor/addon-web-links.js": [vendorFile("@xterm/addon-web-links", "lib/addon-web-links.js"), JS],
  };
}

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
