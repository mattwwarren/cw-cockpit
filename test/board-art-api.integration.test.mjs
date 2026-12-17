import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createBoardArtApi } from "../board-art-api.mjs";
import { makePack, startHomeFixture } from "./board-art-fixtures.mjs";
import { rawRequest } from "./http-fixtures.mjs";

test("board art HTTP adapter validates routes and returns verified pack bytes", async (t) => {
  const pack = makePack();
  const cacheRoot = mkdtempSync(join(tmpdir(), "cockpit-art-api-"));
  const oldCacheRoot = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = cacheRoot;
  const home = await startHomeFixture({ pack });
  const api = createBoardArtApi(home.url);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const address = /** @type {import("node:net").AddressInfo} */ (server.address());
    if (req.headers.host !== `127.0.0.1:${address.port}` || url.searchParams.get("t") !== "secret") {
      res.writeHead(403).end("forbidden");
      return;
    }
    if (!(await api(req, res, url))) res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  t.after(async () => {
    await new Promise((resolve) => server.close(() => resolve(undefined)));
    await home.close();
    if (oldCacheRoot === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = oldCacheRoot;
    rmSync(cacheRoot, { recursive: true, force: true });
  });
  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  const call = (path, method = "GET") => rawRequest({ host: "127.0.0.1", port, path, method });
  const indexPath = "/api/board-art/index.json?t=secret";
  assert.equal((await call("/api/board-art/index.json?t=bad")).status, 403);
  assert.equal((await call("/api/board-art/" + "a".repeat(64) + "/../manifest.json?t=secret")).status, 404);
  assert.equal((await call(indexPath, "POST")).status, 405);
  assert.equal(home.counts.index, 0, "rejected targets do not contact Home");
  const indexResponse = await call(indexPath);
  assert.equal(indexResponse.status, 200);
  const upstreamAssets = home.counts.assets;
  assert.equal(indexResponse.headers["cache-control"], "no-store");
  assert.equal(indexResponse.headers["x-content-type-options"], "nosniff");
  assert.deepEqual(JSON.parse(indexResponse.body.toString()), pack.index);
  for (const path of ["manifest.json", "background.png", "a/0.png"]) {
    const asset = pack.assets.get(path);
    assert.ok(asset);
    const response = await call(`/api/board-art/${pack.index.revision}/${path}?t=secret`);
    assert.equal(response.status, 200, path);
    assert.ok(response.body.equals(asset), path);
    assert.equal(response.headers["x-content-type-options"], "nosniff");
  }
  assert.equal(home.counts.assets, upstreamAssets, "verified local asset reads do not fetch assets from Home");
});
