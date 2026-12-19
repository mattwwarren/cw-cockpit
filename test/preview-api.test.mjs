import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createPreviewApi } from "../preview-api.mjs";
import { useTempDir } from "./launcher-fixture.mjs";

const temp = useTempDir();

/** The handler reads no field of res; a bare object stands in for ServerResponse. */
const RES = /** @type {import("node:http").ServerResponse} */ (/** @type {unknown} */ ({}));

/**
 * The handler with a capturing sendJson double. The handler reads only req.method,
 * url.searchParams and the injected sendJson, so the res argument is a bare object.
 */
/**
 * @param {{ root?: string, allowed?: boolean, getRoot?: () => Promise<string> }} [opts]
 */
function harness({ root, allowed = true, getRoot } = {}) {
  /** @type {{ status: number, body: any }[]} */
  const sent = [];
  const sendJson = (_res, status, body) => void sent.push({ status, body });
  const spy = { calls: 0 };
  const api = createPreviewApi({
    getRoot:
      getRoot ??
      (async () => {
        spy.calls += 1;
        return root;
      }),
    sendJson,
    isAllowed: () => allowed,
  });
  const call = (method, query = "") => api({ method }, RES, new URL(`http://x/api/preview${query}`));
  return { call, sent, spy };
}

function workspace() {
  const base = temp.fresh();
  const root = join(base, "ws");
  mkdirSync(root);
  mkdirSync(join(base, "outside"));
  writeFileSync(join(root, "notes.md"), "# Notes");
  writeFileSync(join(root, "data.txt"), "plain");
  writeFileSync(join(base, "outside", "secret.md"), "# outside");
  return { root, base };
}

const q = (path, extra = "") => `?path=${encodeURIComponent(path)}${extra}`;

test("other paths are not this handler's: it returns false and sends nothing", async () => {
  const { root } = workspace();
  const { sent } = harness({ root });
  const handled = await createPreviewApi({ getRoot: async () => root, sendJson: () => {}, isAllowed: () => true })(
    { method: "GET" },
    RES,
    new URL("http://x/api/tree"),
  );
  assert.equal(handled, false);
  assert.equal(sent.length, 0);
});

test("a GET renders: 200 with exactly source, html, etag, mtimeMs and size", async () => {
  const { root } = workspace();
  const h = harness({ root });
  assert.equal(await h.call("GET", q(join(root, "notes.md"))), true);
  assert.equal(h.sent[0].status, 200);
  assert.deepEqual(Object.keys(h.sent[0].body).sort(), ["etag", "html", "mtimeMs", "size", "source"]);
  assert.equal(h.sent[0].body.source, "# Notes");
});

test("a matching etag answers 200 with {unchanged: true, etag} and no html", async () => {
  const { root } = workspace();
  const h = harness({ root });
  await h.call("GET", q(join(root, "notes.md")));
  const { etag } = h.sent[0].body;
  await h.call("GET", q(join(root, "notes.md"), `&etag=${encodeURIComponent(etag)}`));
  assert.equal(h.sent[1].status, 200);
  assert.deepEqual(h.sent[1].body, { unchanged: true, etag });
});

test("a missing path is bad_path (400) with a code", async () => {
  const { root } = workspace();
  const h = harness({ root });
  await h.call("GET", "");
  assert.equal(h.sent[0].status, 400);
  assert.equal(h.sent[0].body.code, "bad_path");
});

test("a relative path is bad_path (400)", async () => {
  const { root } = workspace();
  const h = harness({ root });
  await h.call("GET", q("notes.md"));
  assert.equal(h.sent[0].status, 400);
  assert.equal(h.sent[0].body.code, "bad_path");
});

test("an unsupported extension is unsupported (415)", async () => {
  const { root } = workspace();
  const h = harness({ root });
  await h.call("GET", q(join(root, "data.txt")));
  assert.equal(h.sent[0].status, 415);
  assert.equal(h.sent[0].body.code, "unsupported");
});

test("a missing file is not_found (404) and the body carries the code", async () => {
  const { root } = workspace();
  const h = harness({ root });
  await h.call("GET", q(join(root, "nope.md")));
  assert.equal(h.sent[0].status, 404);
  assert.equal(h.sent[0].body.code, "not_found");
  assert.equal(typeof h.sent[0].body.error, "string");
});

test("a path outside the root is outside_root (403)", async () => {
  const { root, base } = workspace();
  const h = harness({ root });
  await h.call("GET", q(join(base, "outside", "secret.md")));
  assert.equal(h.sent[0].status, 403);
  assert.equal(h.sent[0].body.code, "outside_root");
});

test("a file over the cap is too_large (413)", async () => {
  const { root } = workspace();
  writeFileSync(join(root, "big.md"), Buffer.alloc(2 * 1024 * 1024 + 1, "a"));
  const h = harness({ root });
  await h.call("GET", q(join(root, "big.md")));
  assert.equal(h.sent[0].status, 413);
  assert.equal(h.sent[0].body.code, "too_large");
});

test("LAN without COCKPIT_ALLOW_LAN_LAUNCH is lan_disabled (403) and does no file work", async () => {
  const { root } = workspace();
  const h = harness({ root, allowed: false });
  await h.call("GET", q(join(root, "notes.md")));
  assert.equal(h.sent[0].status, 403);
  assert.equal(h.sent[0].body.code, "lan_disabled");
  assert.equal(h.spy.calls, 0, "getRoot must not be called when shell access is refused");
});

test("a non-GET method is 405 for POST, PUT and DELETE", async () => {
  const { root } = workspace();
  const h = harness({ root });
  for (const method of ["POST", "PUT", "DELETE"]) {
    await h.call(method, q(join(root, "notes.md")));
  }
  assert.deepEqual(
    h.sent.map((s) => s.status),
    [405, 405, 405],
  );
  assert.equal(h.spy.calls, 0);
});

test("an unexpected error is 502 with {error: 'preview failed', code: 'failed'}", async () => {
  const h = harness({
    getRoot: async () => {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    },
  });
  const { root } = workspace();
  await h.call("GET", q(join(root, "notes.md")));
  assert.equal(h.sent[0].status, 502);
  assert.deepEqual(h.sent[0].body, { error: "preview failed", code: "failed" });
});
