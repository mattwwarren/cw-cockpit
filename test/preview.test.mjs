import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_PREVIEW_BYTES, PREVIEW_ERROR_CODES, PreviewError, readPreview, resolvePreviewFile } from "../preview.mjs";
import { useTempDir } from "./launcher-fixture.mjs";

/**
 * A render, not the unchanged shape. The union from readPreview narrows on `html`.
 * @param {Awaited<ReturnType<typeof readPreview>>} out
 * @returns {{ source: string, html: string, etag: string, mtimeMs: number, size: number }}
 */
function asRendered(out) {
  if (!("html" in out)) throw new Error("expected a render, got unchanged");
  return out;
}

const CSP_PREFIX = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy"';
const temp = useTempDir();

/**
 * A workspace root, a sibling `outside` directory, a prefix sibling `${root}-evil`, and the
 * files and symlinks each case needs. Built per case from a fresh directory.
 */
function tree() {
  const base = temp.fresh();
  const root = join(base, "ws");
  const outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  mkdirSync(`${root}-evil`);
  writeFileSync(join(root, "notes.md"), "# Notes");
  writeFileSync(join(root, "page.html"), "<p>page</p>");
  writeFileSync(join(root, ".env"), "SECRET=1");
  writeFileSync(join(root, "data.txt"), "plain");
  writeFileSync(join(outside, "secret.md"), "# outside");
  writeFileSync(join(`${root}-evil`, "leak.md"), "# leak");
  symlinkSync(outside, join(root, "evil"));
  symlinkSync(join(root, ".env"), join(root, "linked.md"));
  symlinkSync(join(root, "page.html"), join(root, "alias.md"));
  return { base, root, outside };
}

/** Assert a rejected promise is a PreviewError with the given code and status. */
async function assertRefused(promise, code, status) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof PreviewError, `expected PreviewError, got ${e}`);
    assert.equal(e.code, code);
    assert.equal(e.status, status);
    return true;
  });
}

test("a raw .. string that resolves outside the root is outside_root (403)", async () => {
  const { root } = tree();
  await assertRefused(resolvePreviewFile(root, `${root}/../outside/secret.md`), "outside_root", 403);
});

test("a symlink that escapes the root is outside_root (403)", async () => {
  const { root } = tree();
  await assertRefused(resolvePreviewFile(root, join(root, "evil", "secret.md")), "outside_root", 403);
});

test("a prefix-sibling directory of the root is outside_root (403)", async () => {
  const { root } = tree();
  await assertRefused(resolvePreviewFile(root, `${root}-evil/leak.md`), "outside_root", 403);
});

test("NUL in the path is bad_path (400)", async () => {
  const { root } = tree();
  await assertRefused(resolvePreviewFile(root, `${join(root, "notes.md")}\0`), "bad_path", 400);
});

test("a relative path is bad_path (400)", async () => {
  const { root } = tree();
  await assertRefused(resolvePreviewFile(root, "notes.md"), "bad_path", 400);
});

test("a missing or non-string path is bad_path (400)", async () => {
  const { root } = tree();
  await assertRefused(resolvePreviewFile(root, undefined), "bad_path", 400);
  await assertRefused(resolvePreviewFile(root, 42), "bad_path", 400);
});

test("a directory named x.md is not_found (404)", async () => {
  const { root } = tree();
  mkdirSync(join(root, "dir.md"));
  await assertRefused(resolvePreviewFile(root, join(root, "dir.md")), "not_found", 404);
});

test("a missing file is not_found (404)", async () => {
  const { root } = tree();
  await assertRefused(resolvePreviewFile(root, join(root, "nope.md")), "not_found", 404);
});

test("an unsupported extension on the request path is unsupported (415)", async () => {
  const { root } = tree();
  await assertRefused(resolvePreviewFile(root, join(root, "data.txt")), "unsupported", 415);
});

test("an in-root .md symlink to a non-previewable file is unsupported (415), checked on the resolved path", async () => {
  const { root } = tree();
  await assertRefused(resolvePreviewFile(root, join(root, "linked.md")), "unsupported", 415);
});

test("an in-root .md symlink to an in-root .html file resolves with the html kind", async () => {
  const { root } = tree();
  const resolved = await resolvePreviewFile(root, join(root, "alias.md"));
  assert.equal(resolved.kind, "html");
  const out = asRendered(await readPreview({ root, path: join(root, "alias.md") }));
  assert.match(out.html, /<p>page<\/p>/);
});

test("a root that does not exist is not_found (404)", async () => {
  const { base } = tree();
  await assertRefused(resolvePreviewFile(join(base, "missing"), join(base, "missing", "a.md")), "not_found", 404);
});

test("a file over the cap is too_large (413) and is not rendered", async () => {
  const { root } = tree();
  writeFileSync(join(root, "big.md"), Buffer.alloc(MAX_PREVIEW_BYTES + 1, "a"));
  await assertRefused(readPreview({ root, path: join(root, "big.md") }), "too_large", 413);
});

test("a readable file renders as a complete document with an etag and stat fields", async () => {
  const { root } = tree();
  const out = asRendered(await readPreview({ root, path: join(root, "notes.md") }));
  assert.deepEqual(Object.keys(out).sort(), ["etag", "html", "mtimeMs", "size", "source"]);
  assert.ok(out.html.startsWith(CSP_PREFIX), out.html.slice(0, 120));
  assert.match(out.html, /<h1[^>]*>Notes<\/h1>/);
  assert.equal(out.etag, `${out.mtimeMs}-${out.size}`);
});

test("the same etag returns unchanged without rendering; a changed file changes the etag", async () => {
  const { root } = tree();
  const path = join(root, "notes.md");
  const first = await readPreview({ root, path });
  const again = await readPreview({ root, path, etag: first.etag });
  assert.deepEqual(again, { unchanged: true, etag: first.etag });
  writeFileSync(path, "# Changed and longer");
  const after = asRendered(await readPreview({ root, path, etag: first.etag }));
  assert.notEqual(after.etag, first.etag);
  assert.ok(asRendered(after).html);
});

test("the typed code set is exactly the six names (no failed, no unreadable)", () => {
  assert.deepEqual([...PREVIEW_ERROR_CODES].sort(), [
    "bad_path",
    "lan_disabled",
    "not_found",
    "outside_root",
    "too_large",
    "unsupported",
  ]);
});
