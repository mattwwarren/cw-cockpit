import assert from "node:assert/strict";
import { test } from "node:test";
import { baseName, dirName, findPreviewLinks, normalizePath, resolvePreviewPath } from "../public/lib/preview-links.js";

const DIR = "/home/me/ws/proj";
const paths = (/** @type {string} */ line) => findPreviewLinks(line, DIR).map((l) => l.path);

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

test("sentence punctuation and quoting around a path are not part of it", () => {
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

test("two links in one line are both found, and a URL tail is not a path", () => {
  assert.deepEqual(paths("docs/a.md see https://x.example/d/e.md and docs/b.md"), [
    "/home/me/ws/proj/docs/a.md",
    "/home/me/ws/proj/docs/b.md",
  ]);
});

test("a 5,000-character line with no match completes quickly", () => {
  const line = "a/".repeat(2500);
  const started = performance.now();
  assert.deepEqual(findPreviewLinks(line, DIR), []);
  assert.ok(performance.now() - started < 1000, "link scan took too long");
});
