# Markdown / HTML Preview Pane (F2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ctrl-click a `.md` / `.markdown` / `.html` / `.htm` path printed in a terminal pane and read the rendered file in a new `preview` pane beside it, refreshed when the file changes, read-only and inert (no scripts).

**Architecture:** The server renders (markdown parser + sanitizer) behind a small renderer registry and serves it from a token-gated, realpath-contained `/api/preview`. The page shows the result in a sandboxed `srcdoc` iframe under a restrictive CSP. The pane kind registers through a `core/` registry so `layout.js` and `persistence.js` never import the feature (the import-cycle gate). Opening is one function, `openPreview`, reached by a page event so `panes.js` does not import the feature either.

**Tech Stack:** Node ESM (`tsc --strict` for root `*.mjs`), `marked`, `sanitize-html`, native browser ES modules, node `--test`, Playwright-driven Electron e2e.

**Spec:** `docs/superpowers/specs/2026-11-15-pane-mobility-and-preview-design.md` (section "F2: preview pane", decisions D-3..D-7, D-9). **Depends on F1** (`docs/superpowers/plans/2026-11-15-pane-mobility.md`): the preview pane is moved with F1's header menu and `pane-move.js`.

## Global Constraints

- Previewed files are **inert** (D-4): no scripts run; the iframe's `srcdoc` document starts with the CSP `default-src 'none'; style-src 'unsafe-inline'; img-src data:`; the iframe `sandbox` attribute never contains `allow-scripts` (a unit test pins the exact value).
- The preview is **read-only** (D-5): no input to agents, no comments, no message box.
- Containment: only files whose realpath sits under the configured workspace root, re-checked on every read (D-7). Absolute paths only on the wire.
- Size cap: files larger than 2 MB (`2 * 1024 * 1024` bytes) are not rendered.
- Server code is root `*.mjs`, `tsc --strict` clean, with node tests. `server.mjs` and `launcher.mjs` are over the 400-line budget and may only shrink: `server.mjs` must not end longer than its `scripts/size-budget.json` entry (457).
- Every source file <= 400 lines; raw colours, `font-size` px and `z-index` numbers only in `public/styles/tokens.css`; layering `lib <- core <- features <- app`; `scripts/import-cycles.json` must not gain or grow an entry (no member of the ten-module cycle may import `features/preview.js`).
- Pinned dependency versions (the repo pins exact versions: use `--save-exact`).
- No suppression comments. A new convention goes in `UX-CONVENTIONS.md` together with its e2e test.
- Run `scripts/ci-local.sh` until it prints `GATE PASSED` before the final push.

## File Structure

- Create `preview-render.mjs`: sanitizer config, `buildDocument`, renderer registry (`renderPreview`, `registerRenderer`).
- Create `preview.mjs`: `resolvePreviewFile`, `readPreview`, `PreviewError`, `MAX_PREVIEW_BYTES`.
- Create `preview-api.mjs`: `createPreviewApi` request handler.
- Modify `server.mjs`: wire the handler; shrink two hand-rolled JSON responses to `sendJson` (net line count does not grow).
- Create `public/lib/preview-links.js`: path detection and resolution (pure). Create `public/lib/preview-problems.js`: user text for typed errors (pure).
- Modify `public/lib/kinds.js`, `public/lib/layout.js`, `public/lib/events.js`: `KIND_PREVIEW`, `paneKey`, `cleanSpec`, `PREVIEW_OPEN_EVENT`.
- Create `public/core/pane-kinds.js`: the registry. Modify `public/features/persistence.js` (restore through the registry), `public/features/panes.js` (`disposePane` hook, link provider), `public/features/tab-groups.js` (`workspaceOf` skips preview panes).
- Create `public/features/preview.js`, `public/styles/preview.css`; modify `public/index.html`, `public/app.js`.
- Tests: `test/preview-render.test.mjs`, `test/preview.test.mjs`, `test/preview-api.test.mjs`, `test/preview-links.test.mjs`, `test/preview-problems.test.mjs`, `test/layout.test.mjs`, `test/e2e/preview.e2e.mjs`.
- Docs: `UX-CONVENTIONS.md`, `README.md` (remove the "Not done yet" line, add a Preview section).

---

### Task 1: Render pipeline (`preview-render.mjs`)

**Files:**
- Create: `preview-render.mjs`
- Test: `test/preview-render.test.mjs`
- Modify: `package.json`, `pnpm-lock.yaml` (dependencies)

**Interfaces:**
- Produces: `CSP: string`; `sanitize(html: string): string`; `buildDocument(body: string): string`; `renderPreview(kind: "markdown" | "html", text: string): string` (a complete HTML document); `registerRenderer(kind: string, fn: (text: string) => string): void`.

- [ ] **Step 1: Install pinned dependencies**

Run: `pnpm add --save-exact marked sanitize-html && pnpm add --save-dev --save-exact @types/sanitize-html`
Expected: `package.json` lists exact versions (no `^`), `pnpm-lock.yaml` updated. Record the resolved versions in the commit message.

- [ ] **Step 2: Write the failing tests** (`test/preview-render.test.mjs`)

```js
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDocument, CSP, renderPreview, sanitize } from "../preview-render.mjs";

const rendered = (html) => sanitize(html);

test("scripts, handlers, javascript: URLs and active embeds are removed", () => {
  assert.doesNotMatch(rendered("<p>ok</p><script>alert(1)</script>"), /script|alert/);
  assert.doesNotMatch(rendered('<img src="x" onerror="alert(1)">'), /onerror|alert/);
  assert.doesNotMatch(rendered('<a href="javascript:alert(1)">x</a>'), /javascript:/);
  assert.doesNotMatch(rendered('<a href="  JaVaScRiPt:alert(1)">x</a>'), /javascript:/i);
  for (const tag of ["iframe", "object", "embed", "form", "svg", "math", "base", "link", "meta"]) {
    assert.doesNotMatch(rendered(`<${tag} src="x" href="x" action="x"></${tag}>`), new RegExp(`<${tag}`), tag);
  }
  assert.doesNotMatch(rendered('<p onclick="alert(1)" onmouseover="alert(2)">x</p>'), /onclick|onmouseover/);
});

test("structure, styles and data images survive", () => {
  assert.match(rendered("<h2>Title</h2><table><tr><td>a</td></tr></table>"), /<h2>Title<\/h2>.*<table>/s);
  assert.match(rendered("<style>p{color:red}</style><p class='a'>x</p>"), /<style>p\{color:red\}<\/style>/);
  assert.match(rendered("<p class='a' style='color:red'>x</p>"), /class="a"/);
  assert.match(rendered('<img src="data:image/png;base64,AAAA" alt="a">'), /src="data:image\/png;base64,AAAA"/);
  assert.doesNotMatch(rendered('<img src="https://example.com/x.png">'), /example\.com/);
  assert.match(rendered('<a href="https://example.com/">x</a>'), /href="https:\/\/example\.com\/"/);
});

test("a full HTML document keeps its body but not its head text", () => {
  const out = rendered("<html><head><title>Secret Title</title></head><body><p>body text</p></body></html>");
  assert.match(out, /body text/);
  assert.doesNotMatch(out, /Secret Title/);
});

test("markdown renders GFM and still sanitizes raw HTML inside it", () => {
  const doc = renderPreview("markdown", "# Hello\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n\n<script>alert(1)</script>\n");
  assert.match(doc, /<h1[^>]*>Hello<\/h1>/);
  assert.match(doc, /<table>/);
  assert.match(doc, /<input[^>]*type="checkbox"[^>]*checked/);
  assert.doesNotMatch(doc, /<script|alert/);
});

test("the document starts with the CSP meta, and sanitized content can never add another", () => {
  const doc = renderPreview("html", '<meta http-equiv="Content-Security-Policy" content="default-src *"><p>x</p>');
  assert.ok(doc.startsWith("<!doctype html>"));
  assert.equal(doc.split("Content-Security-Policy").length - 1, 1);
  assert.ok(doc.includes(`content="${CSP}"`));
  assert.equal(CSP, "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  assert.ok(buildDocument("<p>x</p>").indexOf("Content-Security-Policy") < buildDocument("<p>x</p>").indexOf("<body>"));
});

test("an unknown renderer kind is an error, not a passthrough", () => {
  assert.throws(() => renderPreview("pdf", "x"), /no renderer/);
});
```

- [ ] **Step 3: Run to verify failure**

Run: `node --test test/preview-render.test.mjs`
Expected: FAIL (`Cannot find module '../preview-render.mjs'`).

- [ ] **Step 4: Implement `preview-render.mjs`**

```js
// Turns a previewed file into a complete, inert HTML document. Everything that leaves this module
// is sanitized AND wrapped in a document whose first element is a restrictive CSP meta, so a
// sanitizer miss still cannot run script or reach the network. Renderers are a registry (D-6):
// markdown and HTML are the built-ins; config-defined command renderers are a later design.

import { marked } from "marked";
import sanitizeHtml from "sanitize-html";

export const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

/** @type {import("sanitize-html").IOptions} */
const SANITIZE = {
  allowedTags: [...sanitizeHtml.defaults.allowedTags, "img", "del", "ins", "details", "summary", "style", "input"],
  allowedAttributes: {
    "*": ["class", "id", "style", "title", "lang", "dir"],
    a: ["href", "name"],
    img: ["src", "alt", "width", "height"],
    input: ["type", "checked", "disabled"],
    ol: ["start"],
    td: ["align", "colspan", "rowspan"],
    th: ["align", "colspan", "rowspan"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: { img: ["data"] },
  allowProtocolRelative: false,
  // <style> content is not sanitized: the CSP above (no network, no fonts, no images but data:) is
  // what keeps it inert. The document builder guarantees that CSP is the first thing in the head.
  allowVulnerableTags: true,
  nonTextTags: ["script", "textarea", "option", "noscript", "title"],
  disallowedTagsMode: "discard",
};

/** @param {string} html */
export function sanitize(html) {
  return sanitizeHtml(html, SANITIZE);
}

/** @param {string} body  already sanitized */
export function buildDocument(body) {
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    '<meta name="color-scheme" content="light dark">',
    "<style>body{font:16px/1.5 system-ui,sans-serif;margin:1rem;max-width:90ch;overflow-wrap:anywhere}",
    "pre{overflow:auto}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid currentColor;padding:.25rem .5rem}</style>",
    `</head><body>${body}</body></html>`,
  ].join("");
}

/** @type {Map<string, (text: string) => string>} */
const renderers = new Map([
  ["markdown", (text) => sanitize(String(marked.parse(text, { gfm: true, async: false })))],
  ["html", (text) => sanitize(text)],
]);

/**
 * @param {string} kind
 * @param {(text: string) => string} render  returns an HTML fragment; the pipeline sanitizes it anyway
 */
export function registerRenderer(kind, render) {
  renderers.set(kind, (text) => sanitize(render(text)));
}

/**
 * @param {string} kind
 * @param {string} text
 * @returns {string} a complete HTML document
 */
export function renderPreview(kind, text) {
  const render = renderers.get(kind);
  if (!render) throw new Error(`no renderer for ${kind}`);
  return buildDocument(render(text));
}
```

- [ ] **Step 5: Run tests and the strict type check**

Run: `node --test test/preview-render.test.mjs && pnpm exec tsc -p tsconfig.strict.json`
Expected: PASS. If a payload test fails (a tag or attribute survives), tighten `SANITIZE`, never loosen the test. If `marked.parse` typing fails under strict, keep the `String(...)` wrapper (it is not a suppression).

- [ ] **Step 6: Commit**

```bash
git add preview-render.mjs test/preview-render.test.mjs package.json pnpm-lock.yaml
git commit -m "feat(preview): sanitizing markdown/html render pipeline behind a renderer registry"
```

---

### Task 2: File resolution, API handler and server wiring

**Files:**
- Create: `preview.mjs`, `preview-api.mjs`
- Modify: `server.mjs`
- Test: `test/preview.test.mjs`, `test/preview-api.test.mjs`

**Interfaces:**
- Consumes: `renderPreview` (Task 1), `RequestError` from `launcher.mjs`.
- Produces:
  - `MAX_PREVIEW_BYTES: number`
  - `class PreviewError extends RequestError { code: string }` with codes `bad_path | unsupported | not_found | outside_root | too_large | lan_disabled`
  - `resolvePreviewFile(root: string, path: unknown): Promise<{ real: string, kind: "markdown" | "html", size: number, mtimeMs: number }>`
  - `readPreview({ root, path, etag }): Promise<{ html: string, etag: string, mtimeMs: number, size: number } | { unchanged: true, etag: string }>`
  - `createPreviewApi({ getRoot, sendJson, isAllowed }): (req, res, url) => Promise<boolean>`

- [ ] **Step 1: Write the failing resolution tests** (`test/preview.test.mjs`)

```js
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { MAX_PREVIEW_BYTES, PreviewError, readPreview, resolvePreviewFile } from "../preview.mjs";

let base;
let root;
let outside;
before(() => {
  base = mkdtempSync(join(tmpdir(), "preview-"));
  root = join(base, "ws");
  outside = join(base, "elsewhere");
  mkdirSync(join(root, "sub"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(root, "a.md"), "# Hi\n");
  writeFileSync(join(root, "sub", "b.html"), "<p>b</p>");
  writeFileSync(join(root, "notes.txt"), "x");
  writeFileSync(join(outside, "secret.md"), "# secret\n");
  symlinkSync(join(outside, "secret.md"), join(root, "link.md"));
});
after(() => rmSync(base, { recursive: true, force: true }));

const code = (promise) =>
  promise.then(
    () => "ok",
    (e) => (e instanceof PreviewError ? e.code : `other:${e}`),
  );

test("resolves a markdown and an html file under the root", async () => {
  assert.equal((await resolvePreviewFile(root, join(root, "a.md"))).kind, "markdown");
  assert.equal((await resolvePreviewFile(root, join(root, "sub", "b.html"))).kind, "html");
});

test("refuses relative paths, NUL, unsupported extensions, directories and missing files", async () => {
  assert.equal(await code(resolvePreviewFile(root, "a.md")), "bad_path");
  assert.equal(await code(resolvePreviewFile(root, 42)), "bad_path");
  assert.equal(await code(resolvePreviewFile(root, `${join(root, "a.md")}\0.md`)), "bad_path");
  assert.equal(await code(resolvePreviewFile(root, join(root, "notes.txt"))), "unsupported");
  assert.equal(await code(resolvePreviewFile(root, join(root, "sub.md"))), "not_found");
  assert.equal(await code(resolvePreviewFile(root, join(root, "missing.md"))), "not_found");
});

test("refuses a file outside the root, via .., an absolute path, or a symlink", async () => {
  assert.equal(await code(resolvePreviewFile(root, join(outside, "secret.md"))), "outside_root");
  assert.equal(await code(resolvePreviewFile(root, join(root, "..", "elsewhere", "secret.md"))), "outside_root");
  assert.equal(await code(resolvePreviewFile(root, join(root, "link.md"))), "outside_root");
  assert.equal(await code(resolvePreviewFile(`${root}-nope`, join(root, "a.md"))), "not_found");
});

test("a prefix-sibling directory of the root is outside it", async () => {
  mkdirSync(`${root}-evil`);
  writeFileSync(join(`${root}-evil`, "x.md"), "x");
  assert.equal(await code(resolvePreviewFile(root, join(`${root}-evil`, "x.md"))), "outside_root");
});

test("readPreview renders, returns an etag, and answers unchanged for the same etag", async () => {
  const first = await readPreview({ root, path: join(root, "a.md"), etag: "" });
  assert.ok("html" in first && first.html.includes("<h1"));
  const again = await readPreview({ root, path: join(root, "a.md"), etag: first.etag });
  assert.deepEqual(again, { unchanged: true, etag: first.etag });
});

test("a file over the size cap is too_large and is not read", async () => {
  writeFileSync(join(root, "big.md"), "x".repeat(MAX_PREVIEW_BYTES + 1));
  assert.equal(await code(readPreview({ root, path: join(root, "big.md"), etag: "" })), "too_large");
});
```

- [ ] **Step 2: Run to verify failure**

Run: `node --test test/preview.test.mjs`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement `preview.mjs`**

```js
// Reading a file for the preview pane: realpath containment under the workspace root (the same
// rule as launcher.mjs resolveInRoot, applied to files and to absolute paths), a size cap, and a
// stat-based etag so an unchanged file is answered without being read or rendered.

import { readFile, realpath, stat } from "node:fs/promises";
import { extname, sep } from "node:path";
import { RequestError } from "./launcher.mjs";
import { renderPreview } from "./preview-render.mjs";

export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

/** @type {ReadonlyMap<string, "markdown" | "html">} */
const KINDS = new Map([
  [".md", "markdown"],
  [".markdown", "markdown"],
  [".html", "html"],
  [".htm", "html"],
]);

export class PreviewError extends RequestError {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} status
   */
  constructor(code, message, status) {
    super(message, status);
    this.code = code;
  }
}

/**
 * @param {string} root  the configured workspace root
 * @param {unknown} path  request-controlled: validated here
 * @returns {Promise<{ real: string, kind: "markdown" | "html", size: number, mtimeMs: number }>}
 */
export async function resolvePreviewFile(root, path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("\0"))
    throw new PreviewError("bad_path", "path must be absolute", 400);
  const kind = KINDS.get(extname(path).toLowerCase());
  if (!kind) throw new PreviewError("unsupported", "only .md, .markdown, .html and .htm files can be previewed", 415);
  /** @type {string} */
  let realRoot;
  try {
    realRoot = await realpath(root);
  } catch {
    throw new PreviewError("not_found", "workspace root does not exist", 404);
  }
  /** @type {string} */
  let real;
  try {
    real = await realpath(path);
  } catch {
    throw new PreviewError("not_found", "no such file", 404);
  }
  if (!real.startsWith(realRoot + sep))
    throw new PreviewError("outside_root", "previews only read files under the workspace root", 403);
  const info = await stat(real);
  if (!info.isFile()) throw new PreviewError("not_found", "not a regular file", 404);
  return { real, kind, size: info.size, mtimeMs: info.mtimeMs };
}

/**
 * @param {{ root: string, path: unknown, etag?: string }} request
 * @returns {Promise<{ html: string, etag: string, mtimeMs: number, size: number } | { unchanged: true, etag: string }>}
 */
export async function readPreview({ root, path, etag = "" }) {
  const file = await resolvePreviewFile(root, path);
  const tag = `${file.mtimeMs}-${file.size}`;
  if (etag === tag) return { unchanged: true, etag: tag };
  if (file.size > MAX_PREVIEW_BYTES) throw new PreviewError("too_large", "file is larger than 2 MB", 413);
  const text = await readFile(file.real, "utf8");
  // The file may have grown between stat and read.
  if (Buffer.byteLength(text) > MAX_PREVIEW_BYTES) throw new PreviewError("too_large", "file is larger than 2 MB", 413);
  return { html: renderPreview(file.kind, text), etag: tag, mtimeMs: file.mtimeMs, size: file.size };
}
```

Note: `sub.md` in the test is a directory name (create it in the test's `before` with `mkdirSync(join(root, "sub.md"))` so the "not a regular file" branch is exercised; add that line to the `before` block). Run `node --test test/preview.test.mjs` — Expected: PASS.

- [ ] **Step 4: Write the failing handler tests** (`test/preview-api.test.mjs`)

```js
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createPreviewApi } from "../preview-api.mjs";

let root;
before(() => {
  root = mkdtempSync(join(tmpdir(), "preview-api-"));
  writeFileSync(join(root, "a.md"), "# Hi\n");
});
after(() => rmSync(root, { recursive: true, force: true }));

function harness({ allowed = true } = {}) {
  /** @type {{ status: number, body: any } | null} */
  let sent = null;
  const api = createPreviewApi({
    getRoot: async () => root,
    sendJson: (_res, status, body) => {
      sent = { status, body };
    },
    isAllowed: () => allowed,
  });
  const call = async (method, query) => {
    sent = null;
    const handled = await api({ method }, {}, new URL(`http://x/api/preview${query}`));
    return { handled, sent };
  };
  return { call, api };
}

test("ignores other paths", async () => {
  const { api } = harness();
  assert.equal(await api({ method: "GET" }, {}, new URL("http://x/api/agents")), false);
});

test("GET renders a file and returns an etag", async () => {
  const { call } = harness();
  const { handled, sent } = await call("GET", `?path=${encodeURIComponent(join(root, "a.md"))}`);
  assert.equal(handled, true);
  assert.equal(sent?.status, 200);
  assert.match(sent?.body.html, /<h1/);
  assert.ok(sent?.body.etag);
});

test("the same etag answers unchanged; typed errors carry a code", async () => {
  const { call } = harness();
  const file = encodeURIComponent(join(root, "a.md"));
  const first = (await call("GET", `?path=${file}`)).sent?.body.etag;
  assert.deepEqual((await call("GET", `?path=${file}&etag=${first}`)).sent?.body, { unchanged: true, etag: first });
  const missing = await call("GET", `?path=${encodeURIComponent(join(root, "nope.md"))}`);
  assert.equal(missing.sent?.status, 404);
  assert.equal(missing.sent?.body.code, "not_found");
});

test("non-GET is 405 and a LAN bind without shell access is refused", async () => {
  assert.equal((await harness().call("POST", "?path=/x.md")).sent?.status, 405);
  const lan = await harness({ allowed: false }).call("GET", `?path=${encodeURIComponent(join(root, "a.md"))}`);
  assert.equal(lan.sent?.status, 403);
  assert.equal(lan.sent?.body.code, "lan_disabled");
});
```

Run: `node --test test/preview-api.test.mjs` — Expected: FAIL (module missing).

- [ ] **Step 5: Implement `preview-api.mjs`**

```js
// GET /api/preview?path=<absolute>&etag=<previous etag>. Token and Host are checked by server.mjs
// before this runs. Read-only; refused on a non-loopback bind unless terminals are allowed there
// (a preview is a file read of the workspace, the same exposure class as terminals and config).

import { RequestError } from "./launcher.mjs";
import { PreviewError, readPreview } from "./preview.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */

/**
 * @param {{ getRoot: () => Promise<string>, sendJson: (res: ServerResponse, status: number, body: unknown) => void, isAllowed: () => boolean }} deps
 */
export function createPreviewApi({ getRoot, sendJson, isAllowed }) {
  /**
   * @param {IncomingMessage} req
   * @param {ServerResponse} res
   * @param {URL} url
   * @returns {Promise<boolean>}  whether the request was handled
   */
  return async function handlePreviewApi(req, res, url) {
    if (url.pathname !== "/api/preview") return false;
    try {
      if (req.method !== "GET") throw new RequestError("GET required", 405);
      if (!isAllowed())
        throw new PreviewError(
          "lan_disabled",
          "previews are disabled while bound to a non-loopback address; set COCKPIT_ALLOW_LAN_LAUNCH=1 to allow",
          403,
        );
      const body = await readPreview({
        root: await getRoot(),
        path: url.searchParams.get("path") ?? "",
        etag: url.searchParams.get("etag") ?? "",
      });
      sendJson(res, 200, body);
    } catch (err) {
      if (err instanceof RequestError)
        sendJson(res, err.status, { error: err.message, code: err instanceof PreviewError ? err.code : "bad_request" });
      else sendJson(res, 502, { error: "preview failed", code: "failed" });
    }
    return true;
  };
}
```

Run: `node --test test/preview-api.test.mjs` — Expected: PASS.

- [ ] **Step 6: Wire it into `server.mjs` without growing the file.** Read `scripts/size-budget.json` (`server.mjs` is 457). Make these edits with the Edit tool, exact text:

(a) Add after the `import { createServerRelaunchHandler } ...` line: `import { createPreviewApi } from "./preview-api.mjs";`

(b) After the `const relaunchServer = createServerRelaunchHandler(...)` statement add:

```js
const previewApi = createPreviewApi({
  getRoot: async () => (await loadConfig(CONFIG_PATH)).root,
  sendJson,
  isAllowed: () => SHELL_ACCESS,
});
```

(c) In the request handler, after `if (await handleLauncherApi(req, res, url)) return;` add `if (await previewApi(req, res, url)) return;`

(d) Offset the growth by replacing two hand-rolled JSON responses with the existing `sendJson` (the response is identical apart from `cache-control` on the 502, which only gains `no-store`). Replace

```js
  if (url.pathname === "/api/agents") {
    try {
      const agents = await listAgents();
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(agents));
    } catch (e) {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: errMessage(e) }));
    }
    return;
  }
```

with

```js
  if (url.pathname === "/api/agents") {
    try {
      sendJson(res, 200, await listAgents());
    } catch (e) {
      sendJson(res, 502, { error: errMessage(e) });
    }
    return;
  }
```

and replace

```js
  if (url.pathname === "/api/cw") {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(await cwFeed.get()));
    return;
  }
```

with

```js
  if (url.pathname === "/api/cw") return sendJson(res, 200, await cwFeed.get());
```

- [ ] **Step 7: Verify the wiring and the gates**

Run: `pnpm exec tsc -p tsconfig.strict.json && pnpm exec biome check . && node scripts/check-size-budget.mjs && node --test test/*.test.mjs`
Expected: PASS; `wc -l server.mjs` is <= 457. If `check-size-budget` fails because `server.mjs` grew, shorten further the same way (do not edit `scripts/size-budget.json`). Run `node --test test/package.test.mjs`: the packed install must still boot (the new `.mjs` files ship through the `*.mjs` entry in `files`, and the dependencies resolve in a hoisted layout).

- [ ] **Step 8: Commit**

```bash
git add preview.mjs preview-api.mjs server.mjs test/preview.test.mjs test/preview-api.test.mjs
git commit -m "feat(preview): token-gated, realpath-contained /api/preview with typed errors and etag"
```

---

### Task 3: Client logic: kind, keys, links, problem text

**Files:**
- Modify: `public/lib/kinds.js`, `public/lib/layout.js`, `public/lib/events.js`
- Create: `public/lib/preview-links.js`, `public/lib/preview-problems.js`
- Test: `test/layout.test.mjs`, `test/preview-links.test.mjs`, `test/preview-problems.test.mjs`

**Interfaces:**
- Produces: `KIND_PREVIEW = "preview"`, `isPaneKind(kind: unknown): boolean` (kinds.js); `paneKey(kind, sid)` now `sid` for `claude`, `${kind}:${sid}` otherwise (output unchanged for the two existing kinds); `PREVIEW_OPEN_EVENT = "cockpit:preview-open"` (events.js); `findPreviewLinks(line: string, dir: string): { start: number, end: number, text: string, path: string, line: number | null }[]`; `resolvePreviewPath(path: string, dir: string): string | null`; `normalizePath(abs: string): string`; `baseName(path)`, `dirName(path)`; `problemText(code: string, ctx: { path: string, root: string }): string`.

- [ ] **Step 1: Write the failing tests.**

`test/preview-links.test.mjs`:

```js
import assert from "node:assert/strict";
import { test } from "node:test";
import { baseName, dirName, findPreviewLinks, normalizePath, resolvePreviewPath } from "../public/lib/preview-links.js";

const DIR = "/home/me/ws/proj";
const paths = (line) => findPreviewLinks(line, DIR).map((l) => l.path);

test("finds absolute, relative and dotted paths with the four extensions", () => {
  assert.deepEqual(paths("see /home/me/ws/proj/docs/rfc.md now"), ["/home/me/ws/proj/docs/rfc.md"]);
  assert.deepEqual(paths("wrote docs/plan.markdown"), ["/home/me/ws/proj/docs/plan.markdown"]);
  assert.deepEqual(paths("open ./out/report.html and ../x/y.htm"), [
    "/home/me/ws/proj/out/report.html",
    "/home/me/ws/x/y.htm",
  ]);
  assert.deepEqual(paths("README.md"), ["/home/me/ws/proj/README.md"]);
});

test("ignores URLs, other extensions, home paths and no-directory relative paths", () => {
  assert.deepEqual(paths("see https://example.com/a/b.html for more"), []);
  assert.deepEqual(paths("notes.txt and image.png and script.js"), []);
  assert.deepEqual(paths("~/notes/x.md"), []);
  assert.deepEqual(findPreviewLinks("docs/rfc.md", ""), []);
  assert.deepEqual(paths("a.md.bak and b.html5"), []);
});

test("a trailing :line[:col] is part of the link but not of the path", () => {
  const [link] = findPreviewLinks("docs/rfc.md:42:7 is wrong", DIR);
  assert.equal(link?.path, "/home/me/ws/proj/docs/rfc.md");
  assert.equal(link?.line, 42);
  assert.equal(link?.text, "docs/rfc.md:42:7");
  assert.equal(link?.start, 0);
  assert.equal(link?.end, "docs/rfc.md:42:7".length);
});

test("sentence punctuation after the extension is not part of the path", () => {
  assert.deepEqual(paths("Saved to docs/a.md."), ["/home/me/ws/proj/docs/a.md"]);
  assert.deepEqual(paths("(docs/a.md), `docs/b.md` and 'docs/c.md'"), [
    "/home/me/ws/proj/docs/a.md",
    "/home/me/ws/proj/docs/b.md",
    "/home/me/ws/proj/docs/c.md",
  ]);
});

test("normalizePath, resolvePreviewPath, baseName, dirName", () => {
  assert.equal(normalizePath("/a/b/../c/./d.md"), "/a/c/d.md");
  assert.equal(normalizePath("/../x.md"), "/x.md");
  assert.equal(resolvePreviewPath("x.md", "/a/b/"), "/a/b/x.md");
  assert.equal(resolvePreviewPath("/abs/x.md", ""), "/abs/x.md");
  assert.equal(resolvePreviewPath("x.md", ""), null);
  assert.equal(resolvePreviewPath("~/x.md", "/a"), null);
  assert.equal(baseName("/a/b/c.md"), "c.md");
  assert.equal(dirName("/a/b/c.md"), "/a/b");
  assert.equal(dirName("/c.md"), "/");
});
```

`test/preview-problems.test.mjs`:

```js
import assert from "node:assert/strict";
import { test } from "node:test";
import { problemText } from "../public/lib/preview-problems.js";

const ctx = { path: "/ws/a.md", root: "/ws" };

test("each typed error has plain-language text naming the file or the rule", () => {
  assert.match(problemText("not_found", ctx), /not found.*\/ws\/a\.md/i);
  assert.match(problemText("outside_root", ctx), /under \/ws/);
  assert.match(problemText("too_large", ctx), /2 MB/);
  assert.match(problemText("unsupported", ctx), /\.md.*\.html/);
  assert.match(problemText("lan_disabled", ctx), /COCKPIT_ALLOW_LAN_LAUNCH/);
  assert.match(problemText("network", ctx), /unavailable/i);
  assert.match(problemText("something-else", ctx), /could not be previewed/i);
});
```

Append to `test/layout.test.mjs` (also add `paneKey` to its import list):

```js
test("paneKey keeps its two existing outputs and namespaces every other kind", () => {
  assert.equal(paneKey("tmux", "cockpit-x"), "tmux:cockpit-x");
  assert.equal(paneKey("claude", "abcd1234"), "abcd1234");
  assert.equal(paneKey("preview", "/ws/a.md"), "preview:/ws/a.md");
});

test("cleanSpec accepts the preview kind and still rejects unknown kinds", () => {
  assert.deepEqual(cleanSpec({ t: "p", k: "preview", id: "/ws/a.md", label: "a.md" }), {
    t: "p",
    k: "preview",
    id: "/ws/a.md",
    label: "a.md",
  });
  assert.equal(cleanSpec({ t: "p", k: "vim", id: "/ws/a.md" }), null);
});
```

Run: `node --test test/preview-links.test.mjs test/preview-problems.test.mjs test/layout.test.mjs`
Expected: FAIL (modules and exports missing).

- [ ] **Step 2: Implement.**

`public/lib/kinds.js`: add after `KIND_CLAUDE`:

```js
export const KIND_PREVIEW = "preview";

/** Every pane kind a saved layout may hold. @param {unknown} kind */
export const isPaneKind = (kind) => kind === KIND_TMUX || kind === KIND_CLAUDE || kind === KIND_PREVIEW;
```

`public/lib/layout.js`: change the import to `import { isPaneKind, KIND_CLAUDE } from "./kinds.js";`, replace `paneKey` with:

```js
// A pane's identity in the panes map and in saved layouts. A Claude agent keeps its bare id (the
// shape saved layouts already use); every other kind is namespaced by its kind.
export const paneKey = (kind, sid) => (kind === KIND_CLAUDE ? sid : `${kind}:${sid}`);
```

and in `cleanSpec` replace `(raw.k !== KIND_CLAUDE && raw.k !== KIND_TMUX)` with `!isPaneKind(raw.k)`.

`public/lib/events.js`: append

```js
/** A path was Ctrl-clicked in a terminal: `detail` is `{ path, source }` (the clicked pane). */
export const PREVIEW_OPEN_EVENT = "cockpit:preview-open";
```

`public/lib/preview-links.js`:

```js
// Pure path detection for preview links in terminal output: no DOM, no state.

const PATH_RE = /(?:[\w@+~.-]*\/)*[\w@+~.-]+\.(?:md|markdown|html?)(?::(\d+)(?::\d+)?)?(?![\w/]|\.\w)/gi;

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
 * @param {string} dir  the pane's working directory ("" when unknown)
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
 * Previewable file paths in one line of terminal text, with their column range (start inclusive,
 * end exclusive, in string indexes) and the line number of a trailing `:12` or `:12:3`.
 * @param {string} line
 * @param {string} dir
 * @returns {{ start: number, end: number, text: string, path: string, line: number | null }[]}
 */
export function findPreviewLinks(line, dir) {
  /** @type {{ start: number, end: number, text: string, path: string, line: number | null }[]} */
  const out = [];
  for (const m of line.matchAll(PATH_RE)) {
    const start = m.index ?? 0;
    if (line[start - 1] === ":") continue; // the tail of a URL such as https://host/a.html
    const text = m[0];
    const path = resolvePreviewPath(text.replace(/:\d+(?::\d+)?$/, ""), dir);
    if (path === null) continue;
    out.push({ start, end: start + text.length, text, path, line: m[1] ? Number(m[1]) : null });
  }
  return out;
}
```

`public/lib/preview-problems.js`:

```js
// Plain-language text for the preview server's typed errors (DESIGN.md: say what is wrong and
// what the operator can do). Pure.

/**
 * @param {string} code  a PreviewError code, "network", or anything else
 * @param {{ path: string, root: string }} ctx
 */
export function problemText(code, { path, root }) {
  switch (code) {
    case "not_found":
      return `File not found: ${path}. It was moved or deleted; the preview returns if it comes back.`;
    case "outside_root":
      return `Previews only read files under ${root || "the workspace root"}. This one is outside it.`;
    case "too_large":
      return "This file is larger than 2 MB, so it is not rendered. Open it in an editor.";
    case "unsupported":
      return "Only .md, .markdown, .html and .htm files can be previewed.";
    case "lan_disabled":
      return "Previews are off while the server is bound to a LAN address (set COCKPIT_ALLOW_LAN_LAUNCH=1 to allow).";
    case "network":
      return "The preview is unavailable: the cockpit server did not answer. It retries automatically.";
    default:
      return "This file could not be previewed.";
  }
}
```

- [ ] **Step 3: Run the tests and static checks**

Run: `node --test test/preview-links.test.mjs test/preview-problems.test.mjs test/layout.test.mjs test/shared-names.test.mjs && pnpm exec tsc -p tsconfig.json && pnpm exec biome check public test`
Expected: PASS. If `paneKey` callers elsewhere (`launch.js:101`, `persistence.js:58`, `menu.js:56`, `tabs.js:163`, `servers.js`) change behaviour, the grep is wrong: they pass `KIND_TMUX` or a claude kind only, and both outputs are unchanged by the new definition (the unit test above pins that).

- [ ] **Step 4: Commit**

```bash
git add public/lib test
git commit -m "feat(preview): preview pane kind, link detection and error text (pure logic)"
```

---

### Task 4: The pane-kind registry and the hooks existing code needs

**Files:**
- Create: `public/core/pane-kinds.js`
- Modify: `public/features/persistence.js`, `public/features/panes.js` (`disposePane`), `public/features/tab-groups.js` (`workspaceOf`)
- Test: `test/layout.test.mjs` (a `workspaceOf` rule can only be e2e-tested; the registry is covered by the Task 6 e2e)

**Interfaces:**
- Produces: `registerPaneKind(kind: string, def: { restore: (spec: { id: string, label: string }) => Pane | null, sourceDecided?: () => boolean }): void`; `paneKindDef(kind: string)`.
- A pane may carry `dispose(): void`; `disposePane` calls it instead of touching `ro`, `ws` and `term`.

- [ ] **Step 1: Check what touches `.term`, `.ws` or `.fit` on every pane** so non-terminal panes cannot crash them.

Run: `grep -rn "\.term\b\|\.ws\b\|\.fit\b\|\.mounted" public --include=*.js | grep -v "^public/features/panes.js"`
Expected: a short list (for example `desktop-actions.js` for copy and paste, `tabs.js` focus). For every hit that runs on an arbitrary pane (not a terminal-specific path), guard it with `pane.term`/`pane.mounted` or `pane.kind` so a preview pane (no `term`, `ws`, `fit`; `mounted: false`) is skipped. Record the guarded lines in the commit message.

- [ ] **Step 2: Create `public/core/pane-kinds.js`**

```js
// Pane kinds that are not terminals register here, so the restore code in features/ never imports
// the feature that owns the kind (ARCHITECTURE.md "Structural debt": ten feature modules already
// form one import cycle and it must not grow). The registering feature runs at app start, before
// the saved layout is restored.

/**
 * @typedef {{ restore: (spec: { id: string, label: string }) => any | null, sourceDecided?: () => boolean }} PaneKindDef
 */

/** @type {Map<string, PaneKindDef>} */
const kinds = new Map();

/** @param {string} kind @param {PaneKindDef} def */
export const registerPaneKind = (kind, def) => void kinds.set(kind, def);

/** @param {string} kind */
export const paneKindDef = (kind) => kinds.get(kind);
```

- [ ] **Step 3: Edit `public/features/persistence.js`.**

Add `import { paneKindDef } from "../core/pane-kinds.js";` with the other core imports. In `buildSpec`, replace the leaf branch so a registered kind restores itself:

```js
function buildSpec(spec) {
  if (spec.t === "p") {
    const def = paneKindDef(spec.k);
    if (def) {
      if (state.panes.has(paneKey(spec.k, spec.id))) return null;
      const pane = def.restore({ id: spec.id, label: spec.label });
      if (!pane) return null;
      built.push(pane);
      return pane.node;
    }
    const live = liveSpec(spec.k, spec.id, spec.label);
    if (!live || state.panes.has(paneKey(live.kind, live.id))) return null;
    const pane = createPane(live);
    built.push(pane);
    return pane.node;
  }
```

(the split branch below it is unchanged), and replace `sourceDecided` with:

```js
const sourceDecided = (kind) =>
  paneKindDef(kind)?.sourceDecided?.() ??
  (kind === KIND_TMUX ? state.terminalsOk || !state.launchInfo.shellAccess : state.agentsOk);
```

- [ ] **Step 4: Edit `disposePane` in `public/features/panes.js`:**

```js
// Idempotent: removePane disposes a pane and closeTab then disposes every leaf again.
export function disposePane(pane) {
  if (pane.closed) return;
  pane.closed = true;
  if (pane.dispose) pane.dispose();
  else {
    pane.ro?.disconnect();
    pane.ws?.close();
    pane.term.dispose();
  }
  state.panes.delete(pane.key);
}
```

- [ ] **Step 5: Edit `workspaceOf` in `public/features/tab-groups.js`** so a preview never decides which workspace group a tab belongs to (swapping a preview to the left must not move the tab to another group):

```js
// A tab belongs to the directory of its first terminal pane. A preview pane only decides it when it
// is alone, so moving a preview within a tab never moves the tab between groups.
export const workspaceOf = (tab) => {
  const leaves = leavesOf(tab.root);
  return (leaves.find((p) => p.kind !== KIND_PREVIEW) ?? leaves[0])?.dir || "Unknown location";
};
```

and add `import { KIND_PREVIEW } from "../lib/kinds.js";` (merge with an existing `kinds.js` import if the file has one).

- [ ] **Step 6: Verify nothing regressed**

Run: `pnpm exec tsc -p tsconfig.json && pnpm exec biome check public && node scripts/check-import-cycles.mjs && node scripts/check-layering.mjs && node --test --test-concurrency=1 test/e2e/boot.e2e.mjs test/e2e/chrome.e2e.mjs test/e2e/keyboard.e2e.mjs`
Expected: PASS; the import-cycle check reports no growth.

- [ ] **Step 7: Commit**

```bash
git add public
git commit -m "refactor(panes): pane-kind registry, disposePane hook, preview-neutral workspace grouping"
```

---

### Task 5: The preview pane

**Files:**
- Create: `public/features/preview.js`, `public/styles/preview.css`
- Modify: `public/index.html` (a `<link>` using the `/m/__T__/` prefix, copied from a neighbouring stylesheet link), `public/app.js` (`initPreview()`), `public/styles/tokens.css` only if a token is missing
- Test: `test/e2e/preview.e2e.mjs` (first tests)

**Interfaces:**
- Consumes: `registerPaneKind` (Task 4), `PREVIEW_OPEN_EVENT`, `KIND_PREVIEW`, `baseName`, `dirName`, `problemText`, `insertSplit`, `createTab`, `activateTab`, `focusPane`, `removePane`, `markFocus`, `saveLayout`.
- Produces: `openPreview({ path, source }): Pane`, `initPreview(): void`. The iframe element has class `preview-frame`; its `sandbox` attribute is exactly `allow-same-origin`.

Design note, named as a structural call: scroll position must survive a reload (DESIGN.md "live updates preserve scroll"), and the page can read an iframe's scroll only when the iframe is same-origin with it. So the sandbox is `allow-same-origin` and nothing else. That is safe here only because no script can run in the document (no `allow-scripts`; the CSP meta forbids script; the sanitizer removes it). The moment scripts become an opt-in (a later design), `allow-same-origin` MUST be dropped in the same change; the unit-style assertion in the e2e test below pins today's exact value so that change cannot happen silently.

- [ ] **Step 1: Write the failing e2e tests** (`test/e2e/preview.e2e.mjs`)

```js
import assert from "node:assert/strict";
import { mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, until, waitForPrompt } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

let c;
let docs;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"] });
  docs = join(c.root, "alpha");
  mkdirSync(docs, { recursive: true });
});
after(async () => {
  await c?.close();
});

const frame = () => c.page.frameLocator(".tabview.active .preview-frame");
const paneCount = () => c.page.locator(".tabview.active .pane").count();

/** Opens the preview for `path` as if its link had been Ctrl-clicked in the focused terminal. */
async function openFromTerminal(path) {
  await c.page.evaluate(async (p) => {
    const base = document.querySelector("script[type=module]").src;
    const { state } = await import(new URL("core/state.js", base).href);
    window.dispatchEvent(new CustomEvent("cockpit:preview-open", { detail: { path: p, source: state.activeTab.focus } }));
  }, path);
}

test("a preview opens beside the terminal, renders markdown, and is accessible", async () => {
  writeFileSync(join(docs, "notes.md"), "# Hello preview\n\nbody text\n");
  await openShell(c, "alpha");
  await openFromTerminal(join(docs, "notes.md"));
  await until("a second pane", async () => (await paneCount()) === 2);
  await frame().locator("h1").waitFor();
  assert.equal(await frame().locator("h1").textContent(), "Hello preview");
  assert.equal(await c.page.locator(".tabview.active .preview-frame").getAttribute("sandbox"), "allow-same-origin");
  await assertAccessible(c.page, "preview");
  await c.shot("preview-markdown");
});

test("an edit to the file refreshes the pane; deleting it keeps the last text and says so", async () => {
  writeFileSync(join(docs, "notes.md"), "# Hello again\n");
  await until("the refreshed heading", async () => (await frame().locator("h1").textContent()) === "Hello again", 15_000);
  unlinkSync(join(docs, "notes.md"));
  await c.page.locator(".tabview.active .preview-note").filter({ hasText: /not found/i }).waitFor({ timeout: 15_000 });
  assert.equal(await frame().locator("h1").textContent(), "Hello again", "the last good content stays visible");
  await c.shot("preview-not-found");
});

test("a script in a previewed HTML file does not run and cannot reach the page", async () => {
  writeFileSync(
    join(docs, "evil.html"),
    '<h1>evil</h1><script>window.top.document.title="pwned"</script><img src="x" onerror="window.top.document.title=\'pwned\'"><a href="javascript:window.top.document.title=\'pwned\'">go</a>',
  );
  await openFromTerminal(join(docs, "evil.html"));
  await frame().locator("h1", { hasText: "evil" }).waitFor();
  await c.page.locator(".tabview.active .preview-frame").first().click({ position: { x: 5, y: 5 } });
  assert.notEqual(await c.page.title(), "pwned");
  assert.equal(await frame().locator("script").count(), 0);
});

test("a file outside the workspace root shows the rule, not its contents", async () => {
  const outside = join(c.root, "..", "outside.md");
  writeFileSync(outside, "# secret outside\n");
  try {
    await openFromTerminal(outside);
    await c.page.locator(".tabview.active .preview-note").filter({ hasText: /only read files under/i }).waitFor({ timeout: 15_000 });
    assert.equal(await frame().getByText("secret outside").count(), 0);
  } finally {
    rmSync(outside, { force: true });
  }
});
```

- [ ] **Step 2: Run to verify failure**

Run: `node --test --test-concurrency=1 test/e2e/preview.e2e.mjs`
Expected: FAIL (no second pane appears: the event has no listener).

- [ ] **Step 3: Create `public/styles/preview.css`**

```css
/* The preview pane reuses .pane, .phead and .pbody. The frame fills the body; the note sits over its
   top edge (later in document order, so no z-index is needed). */
.preview-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  background: var(--panel);
}
.preview-note {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  margin: 0;
  padding: var(--space-1) var(--space-2);
  background: var(--panel);
  border-bottom: 1px solid var(--line);
  font: var(--font-label) / 1.3 var(--font-ui);
}
.preview-note[hidden] {
  display: none;
}
```

Before keeping it, run `grep -n "^\s*--space-\|^\s*--font-ui\|^\s*--font-label\|^\s*--panel\|^\s*--line" public/styles/tokens.css | head`. Replace any token name above that does not exist with the existing token that plays the same role (never a raw value). Add the `<link>` for `preview.css` to `index.html`.

- [ ] **Step 4: Create `public/features/preview.js`**

```js
// The preview pane: a read-only, inert view of one .md / .html file beside the terminal that
// printed its path (D-1, D-4, D-5). The server renders and sanitizes (preview-render.mjs); here the
// result goes into a sandboxed srcdoc iframe. The pane kind registers through core/pane-kinds.js,
// and it is opened by a page event, so no member of the import cycle imports this module.

import { q } from "../core/api.js";
import { el } from "../core/dom.js";
import { registerPaneKind } from "../core/pane-kinds.js";
import { state } from "../core/state.js";
import { PREVIEW_OPEN_EVENT } from "../lib/events.js";
import { KIND_PREVIEW } from "../lib/kinds.js";
import { paneKey } from "../lib/layout.js";
import { baseName, dirName } from "../lib/preview-links.js";
import { problemText } from "../lib/preview-problems.js";
import { focusPane, markFocus, removePane } from "./panes.js";
import { saveLayout } from "./persistence.js";
import { insertSplit } from "./splits.js";
import { activateTab, createTab } from "./tabs.js";

const POLL_MS = 2000;

/** @param {{ path: string }} spec */
export function createPreviewPane({ path }) {
  const key = paneKey(KIND_PREVIEW, path);
  const root = el("div", "pane");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", `preview ${baseName(path)}`);
  const head = el("div", "phead");
  const dot = el("span", "dot");
  const labelEl = el("span", "plabel", baseName(path));
  labelEl.title = path;
  const button = (cls, aria, title, text) => {
    const b = el("button", `iconbtn pbtn ${cls}`);
    b.type = "button";
    b.setAttribute("aria-label", aria);
    b.title = title;
    b.append(text);
    return b;
  };
  const moveBtn = button("movebtn", "pane actions", "Move this pane to another tab or split, or swap it with a neighbour", "⋯");
  moveBtn.setAttribute("aria-haspopup", "menu");
  const closeBtn = button("iconbtn-close pclose", "close pane", "Close preview (the file is untouched)", "×");
  head.append(dot, labelEl, moveBtn, closeBtn);
  const body = el("div", "pbody");
  const frame = /** @type {HTMLIFrameElement} */ (el("iframe", "preview-frame"));
  // allow-same-origin ONLY, so the page can keep the scroll position across refreshes. Safe because
  // nothing in the document can run script (see the file header of preview-render.mjs). If scripts
  // ever become an opt-in, drop allow-same-origin in the same change (e2e/preview.e2e.mjs pins this).
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.title = `Preview of ${baseName(path)}`;
  const note = el("p", "preview-note");
  note.setAttribute("role", "status");
  note.hidden = true;
  body.append(frame, note);
  root.append(head, body);

  const pane = {
    key,
    kind: KIND_PREVIEW,
    sid: path,
    label: baseName(path),
    dir: dirName(path),
    tab: null,
    node: null,
    el: root,
    dot,
    labelEl,
    body,
    frame,
    note,
    etag: "",
    loading: false,
    mounted: false,
    closed: false,
    dispose() {
      frame.srcdoc = "";
    },
  };
  pane.node = { type: "leaf", pane, el: root, parent: null };
  state.panes.set(key, pane);
  root.addEventListener("pointerdown", () => focusPane(pane, false), true);
  closeBtn.addEventListener("click", () => removePane(pane));
  void refresh(pane);
  return pane;
}

function showNote(pane, text) {
  pane.note.textContent = text;
  pane.note.hidden = text === "";
}

function wireDocument(pane, scrollTop) {
  const doc = pane.frame.contentDocument;
  if (!doc) return;
  if (doc.scrollingElement) doc.scrollingElement.scrollTop = scrollTop;
  doc.addEventListener("pointerdown", () => focusPane(pane, false), true);
  doc.addEventListener("click", (e) => {
    const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
    if (!link) return;
    const href = link.getAttribute("href") ?? "";
    if (href.startsWith("#")) return; // same-document anchors work as they are
    e.preventDefault();
    // In the desktop app window.open reaches main.mjs, which hands web URLs to the system browser.
    if (/^https?:/i.test(href)) window.open(href, "_blank", "noopener");
  });
}

function show(pane, html) {
  const scrollTop = pane.frame.contentDocument?.scrollingElement?.scrollTop ?? 0;
  pane.frame.addEventListener("load", () => wireDocument(pane, scrollTop), { once: true });
  pane.frame.srcdoc = html;
}

async function refresh(pane) {
  if (pane.loading || pane.closed) return;
  pane.loading = true;
  const ctx = { path: pane.sid, root: state.launchInfo.root };
  try {
    const r = await fetch(`/api/preview?path=${encodeURIComponent(pane.sid)}&etag=${encodeURIComponent(pane.etag)}&${q}`);
    const body = await r.json();
    if (pane.closed) return;
    if (!r.ok) {
      pane.etag = ""; // so the file is re-read when it comes back
      showNote(pane, problemText(body.code ?? "failed", ctx));
      return;
    }
    showNote(pane, "");
    if (body.unchanged) return;
    pane.etag = body.etag;
    show(pane, body.html);
  } catch {
    if (!pane.closed) showNote(pane, problemText("network", ctx));
  } finally {
    pane.loading = false;
  }
}

// One timer for every preview: only the visible ones poll (DESIGN.md: live updates, no waste).
function poll() {
  if (document.hidden) return;
  for (const pane of state.panes.values())
    if (pane.kind === KIND_PREVIEW && pane.tab && pane.tab === state.activeTab) void refresh(pane);
}

/**
 * Opens (or focuses) the preview for `path`: as a split beside `source` when it is in a tab, else
 * in a tab of its own.
 * @param {{ path: string, source?: { tab: any } | null }} spec
 */
export function openPreview({ path, source }) {
  const existing = state.panes.get(paneKey(KIND_PREVIEW, path));
  if (existing?.tab) {
    activateTab(existing.tab);
    focusPane(existing, false);
    return existing;
  }
  const pane = existing ?? createPreviewPane({ path });
  if (source?.tab) {
    insertSplit(source, pane, "row");
    markFocus(source.tab);
    focusPane(pane, false);
    saveLayout();
  } else {
    activateTab(createTab(pane.node, pane));
  }
  return pane;
}

export function initPreview() {
  registerPaneKind(KIND_PREVIEW, {
    restore: ({ id }) => createPreviewPane({ path: id }),
    sourceDecided: () => true,
  });
  window.addEventListener(PREVIEW_OPEN_EVENT, (e) => {
    const detail = /** @type {CustomEvent} */ (e).detail;
    if (typeof detail?.path === "string") openPreview({ path: detail.path, source: detail.source ?? null });
  });
  setInterval(poll, POLL_MS);
}
```

Then add `import { initPreview } from "./features/preview.js";` and call `initPreview();` in `public/app.js` next to the other `init*` calls, **before** the restore can run (the init sequence already runs before polling starts; confirm by reading `app.js`).

- [ ] **Step 5: Run the e2e tests**

Run: `node --test --test-concurrency=1 test/e2e/preview.e2e.mjs`
Expected: PASS (4 tests). Read `test-results/preview/preview-markdown.png` and `preview-not-found.png`: describe the split layout, the rendered heading, and the note text. If `assertAccessible` flags the iframe (it needs a title: set), the note, or the new buttons, fix the markup; never add to `axe-allowlist.json`. If a restricted token is rejected by `scripts/check-design-tokens.mjs`, replace it with an existing token.

- [ ] **Step 6: Commit**

```bash
git add public test/e2e/preview.e2e.mjs
git commit -m "feat(preview): read-only, inert preview pane with live refresh and typed problem notes"
```

---

### Task 6: Ctrl-click path links in the terminal, restore, and moving a preview (needs F1)

**Files:**
- Modify: `public/features/panes.js` (register a link provider after `pane` is created)
- Test: extend `test/e2e/preview.e2e.mjs`

**Interfaces:**
- Consumes: `findPreviewLinks` (Task 3), `PREVIEW_OPEN_EVENT`, `openPreview` through the page event (no import).

- [ ] **Step 1: Write the failing e2e tests** (append to `test/e2e/preview.e2e.mjs`)

```js
/** Page coordinates of the last visible occurrence of `needle` in the focused terminal, or null. */
async function pointOn(needle) {
  return c.page.evaluate(async (text) => {
    const base = document.querySelector("script[type=module]").src;
    const { state } = await import(new URL("core/state.js", base).href);
    const pane = state.activeTab.focus;
    const buf = pane.term.buffer.active;
    for (let y = buf.length - 1; y >= buf.viewportY; y--) {
      const line = buf.getLine(y)?.translateToString(true) ?? "";
      const x = line.lastIndexOf(text);
      if (x < 0) continue;
      const screen = pane.term.element.querySelector(".xterm-screen").getBoundingClientRect();
      return {
        x: screen.left + ((x + text.length / 2) / pane.term.cols) * screen.width,
        y: screen.top + ((y - buf.viewportY + 0.5) / pane.term.rows) * screen.height,
      };
    }
    return null;
  }, needle);
}

test("Ctrl-click on a printed path opens the preview; a plain click does not", async () => {
  writeFileSync(join(docs, "linked.md"), "# From a link\n");
  await openShell(c, "alpha");
  await c.page.keyboard.type(`echo ${join(docs, "linked.md")}`);
  await c.page.keyboard.press("Enter");
  await c.waitForTerminal(/linked\.md/);
  const point = await pointOn(join(docs, "linked.md"));
  assert.ok(point, "the printed path is on screen");
  const before = await paneCount();
  await c.page.mouse.move(point.x, point.y);
  await c.page.mouse.click(point.x, point.y);
  assert.equal(await paneCount(), before, "a plain click opens nothing");
  await c.page.keyboard.down("Control");
  await c.page.mouse.move(point.x + 1, point.y);
  await c.page.mouse.click(point.x + 1, point.y);
  await c.page.keyboard.up("Control");
  await until("the preview pane", async () => (await paneCount()) === before + 1);
  await frame().locator("h1", { hasText: "From a link" }).waitFor();
  // The same path again focuses the existing pane instead of opening a second one.
  await c.page.keyboard.down("Control");
  await c.page.mouse.click(point.x + 1, point.y);
  await c.page.keyboard.up("Control");
  assert.equal(await paneCount(), before + 1);
});

test("a preview pane can be moved to its own tab, and survives a reload", async () => {
  const tabsBefore = await c.page.locator("#tabs .tab").count();
  await c.page.locator(".tabview.active .pane.focused .movebtn").click();
  await c.page.locator("#menu button", { hasText: "Move to new tab" }).click();
  await until("a tab of its own", async () => (await c.page.locator("#tabs .tab").count()) === tabsBefore + 1);
  await frame().locator("h1", { hasText: "From a link" }).waitFor();
  await c.page.reload();
  await c.page.locator(".tabview .preview-frame").first().waitFor({ state: "attached", timeout: 30_000 });
  const restored = await c.page.evaluate(async () => {
    const base = document.querySelector("script[type=module]").src;
    const { state } = await import(new URL("core/state.js", base).href);
    return [...state.panes.values()].filter((p) => p.kind === "preview").map((p) => p.sid);
  });
  assert.ok(restored.some((p) => p.endsWith("linked.md")), `restored previews: ${restored.join(",")}`);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `node --test --test-concurrency=1 test/e2e/preview.e2e.mjs`
Expected: the two new tests FAIL (Ctrl-click does nothing yet). If the move test fails for a reason inside F1 (the menu or `pane-move.js`), stop: F1 is the dependency and must land first.

- [ ] **Step 3: Register the link provider in `createPane`** (`public/features/panes.js`, directly after `pane.node = ...; state.panes.set(key, pane);`). Add imports `import { PREVIEW_OPEN_EVENT } from "../lib/events.js";` and `import { findPreviewLinks } from "../lib/preview-links.js";`:

```js
  // Ctrl-click (Cmd-click on a Mac) on a printed .md / .html path opens it in a preview pane. The
  // page event keeps this module from importing the preview feature (import-cycle gate). A plain
  // click stays the program's (tmux, claude). Wrapped paths and wide characters are not handled.
  term.registerLinkProvider({
    provideLinks(row, callback) {
      const text = term.buffer.active.getLine(row - 1)?.translateToString(true) ?? "";
      const links = findPreviewLinks(text, pane.dir).map((l) => ({
        range: { start: { x: l.start + 1, y: row }, end: { x: l.end, y: row } },
        text: l.text,
        decorations: { underline: true, pointerCursor: true },
        activate(event) {
          if (event.metaKey || event.ctrlKey)
            window.dispatchEvent(new CustomEvent(PREVIEW_OPEN_EVENT, { detail: { path: l.path, source: pane } }));
        },
      }));
      callback(links.length ? links : undefined);
    },
  });
```

- [ ] **Step 4: Run the e2e tests**

Run: `node --test --test-concurrency=1 test/e2e/preview.e2e.mjs`
Expected: PASS (6 tests). If the Ctrl-click lands but nothing opens, check that xterm's link layer receives the move first (the test moves before clicking); if `pane.dir` is empty for a shell opened from the tree (it comes from `dirOf`, polled from `/api/terminals`), wait for `pane.dir` to be set in the test (`until` on `state.activeTab.focus.dir`) before typing.

- [ ] **Step 5: Static and structural checks**

Run: `pnpm exec tsc -p tsconfig.json && pnpm exec biome check public test && node scripts/check-import-cycles.mjs && node scripts/check-layering.mjs && node --test test/*.test.mjs`
Expected: PASS, and `scripts/import-cycles.json` unchanged (`git diff --stat scripts/import-cycles.json` is empty).

- [ ] **Step 6: Commit**

```bash
git add public test/e2e/preview.e2e.mjs
git commit -m "feat(preview): Ctrl-click a printed path in a terminal to open it in a preview pane"
```

---

### Task 7: Conventions, docs, gate

**Files:**
- Modify: `UX-CONVENTIONS.md`, `README.md`

- [ ] **Step 1: Add the conventions** (in `UX-CONVENTIONS.md`: one line under "Mouse in a terminal", one block under "Panes")

Under "Mouse in a terminal", after the URL line:

```markdown
- Ctrl-click (Cmd-click on macOS) on a printed `.md`, `.markdown`, `.html` or `.htm` path (absolute, or relative to the pane's directory, with an optional `:line`) opens it in a preview pane beside the terminal; a plain click does not; the same path again focuses the existing preview (`test/e2e/preview.e2e.mjs`).
```

Under "Panes":

```markdown
- A preview pane is read-only and inert: it shows a sanitized rendering of one file in a sandboxed
  document whose Content-Security-Policy forbids scripts and the network. A script in a previewed file
  never runs (`test/e2e/preview.e2e.mjs`). The file is reread while the pane is visible and on change
  the text updates with the scroll position kept; a missing, unreadable, oversized or out-of-root file
  shows a plain-language note, keeping the last good text when there was one. Only files under the
  workspace root can be previewed. A preview moves between tabs and splits like any pane, is saved
  with the layout by its path, and never decides which workspace group a tab belongs to unless it is
  alone in the tab.
```

Add to `## Known gaps`:

```markdown
- Preview: paths wrapped across two terminal rows, paths with wide characters before them, and `~/` paths
  are not linked; files outside the workspace root (for example plans under `~/.claude`) cannot be
  previewed; relative images and stylesheets in HTML files do not load (the document may only use inline
  styles and `data:` images); the pane has no keyboard route to open a path other than Ctrl-click.
```

- [ ] **Step 2: Update `README.md`**: remove the `- Markdown / HTML preview pane.` line under "Not done yet", and add a short "Preview" section near the Launcher/Panes documentation (find it with `grep -n "^## " README.md`) covering: Ctrl-click a path, what renders, read-only and inert, root-only, the 2 MB cap, and where the renderer lives (`preview-render.mjs`).

- [ ] **Step 3: Run the whole gate**

Run: `scripts/ci-local.sh`
Expected: it ends with `GATE PASSED`. If a size-budget, token, cycle or axe step fails, fix the cause; never edit a ratchet file to pass.

- [ ] **Step 4: Commit**

```bash
git add UX-CONVENTIONS.md README.md
git commit -m "docs(preview): conventions and README for the preview pane"
```

---

## Self-review

- **Spec coverage:** hotlinks via custom link provider, Ctrl-click, `:line` ignored, plain click untouched (Task 3, 6); one `openPreview` function (Task 5; D-3); kind `preview` saved as `{k, id:<abs path>}` with restore re-reading the file (Task 3, 4, 5; D-7); registry seam so `layout.js`/`persistence.js` do not import the feature (Task 4; D-9); `GET /api/preview` with token, realpath containment, typed errors, 2 MB cap (Task 2); renderer registry with markdown and HTML built-ins (Task 1; D-6); srcdoc iframe, CSP, no scripts, no token in the iframe URL (Task 1, 5; D-4); read-only (no input paths exist; D-5); polling with scroll kept and the not-found banner keeping the last text (Task 5); unit and e2e tests listed in the spec (Tasks 1-6); conventions and README (Task 7). Two deliberate deviations from the spec text, both named in the plan: the iframe `sandbox` is `allow-same-origin` (not empty) so scroll survives refresh, pinned by a test with a note on when it must change; a preview never decides a tab's workspace group (Task 4), which the spec did not address.
- **Placeholder scan:** discovery commands with exact expected outcomes (token names in `preview.css`, the `.term` grep in Task 4 Step 1, `app.js` init order) are the only deferrals; each has a gate or test that fails on a wrong guess. No "TBD", no "similar to".
- **Type consistency:** `readPreview`, `resolvePreviewFile`, `PreviewError.code`, `createPreviewApi`, `renderPreview`, `registerRenderer`, `findPreviewLinks`, `resolvePreviewPath`, `normalizePath`, `baseName`, `dirName`, `problemText`, `registerPaneKind`, `paneKindDef`, `openPreview`, `createPreviewPane`, `PREVIEW_OPEN_EVENT`, `KIND_PREVIEW`, `isPaneKind` are named identically wherever they appear.
