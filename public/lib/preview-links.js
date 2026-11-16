// Pure path detection for preview links in terminal output: no DOM, no state.
//
// A link is a printed path to a previewable file: `.md`, `.markdown`, `.html` or `.htm`, absolute
// or relative, with an optional trailing `:line[:col]`. A path at the start of a token is matched
// by a lookbehind anchor, so the scan is linear on long lines (no nested quantifiers). URLs are
// excluded by span, so the tail of `https://host/a.html` is never a path.

const PATH_RE = /(?<![\w@+~./-])[\w@+~./-]*[\w@+~-]\.(?:md|markdown|html?)(?::\d+(?::\d+)?)?(?![\w/]|\.\w)/gi;
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/\S*/gi;
const LINE_SUFFIX_RE = /:(\d+)(?::\d+)?$/;

/** Collapses `.` and `..` segments of an absolute path. @param {string} abs */
export function normalizePath(abs) {
  /** @type {string[]} */
  const out = [];
  for (const part of abs.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
}

/**
 * The absolute path a printed path means, or null when it cannot be known here: `~/` paths (the
 * page does not know the home directory) and relative paths with no directory to resolve against.
 * @param {string} path
 * @param {string} dir  the pane's recorded directory ("" when unknown)
 */
export function resolvePreviewPath(path, dir) {
  if (path.startsWith("~")) return null;
  if (path.startsWith("/")) return normalizePath(path);
  return dir ? normalizePath(`${dir}/${path}`) : null;
}

/** @param {string} path */
export const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

/** @param {string} path */
export const dirName = (path) => path.slice(0, Math.max(1, path.lastIndexOf("/")));

/**
 * Every preview link on one line of terminal output.
 * @param {string} line
 * @param {string} dir  the pane's recorded directory
 * @returns {{ start: number, end: number, text: string, path: string, line: number | null }[]}
 */
export function findPreviewLinks(line, dir) {
  const urls = [...line.matchAll(URL_RE)].map((m) => [m.index, m.index + m[0].length]);
  /** @type {{ start: number, end: number, text: string, path: string, line: number | null }[]} */
  const links = [];
  for (const m of line.matchAll(PATH_RE)) {
    const start = m.index;
    const text = m[0];
    const end = start + text.length;
    if (urls.some(([from, to]) => start < to && end > from)) continue;
    const suffix = LINE_SUFFIX_RE.exec(text);
    const pathPart = suffix ? text.slice(0, suffix.index) : text;
    const path = resolvePreviewPath(pathPart, dir);
    if (!path) continue;
    links.push({ start, end, text, path, line: suffix ? Number(suffix[1]) : null });
  }
  return links;
}
