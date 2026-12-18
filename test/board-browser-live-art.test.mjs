import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { computeRevision, sha256 } from "../board-art-contract.mjs";
import { createBoardArt } from "../public/features/board-art.js";
import { makeLiveFamily } from "./board-art-fixtures.mjs";
import { artDouble, until } from "./board-browser-art-fixtures.mjs";
import { renderArtPack } from "./replay/board-render-art.mjs";

const row = { key: '["63","cockpit"]', client: "cockpit", ticketId: "63", from: 1, to: 2 };
const alias = createHash("sha256").update("cockpit:63").digest("hex").slice(0, 16);
const delivery = { client: row.client, ticketId: row.ticketId, alias };
function fixture(options = {}) {
  const pack = renderArtPack();
  const fake = artDouble(pack);
  const metadata = {
    ...JSON.parse(makeLiveFamily().get("metadata.json").toString()),
    ...JSON.parse(pack.assets.get("a/metadata.json").toString()),
  };
  const paths = [];
  let invalid = false;
  let failedForm = null;
  const staged = new Set();
  const fetchArt = (url, options) => {
    const live = /\/family\/([a-f0-9]+)\/([^?]+)/.exec(url);
    if (!live) return fake.fetchArt(url, options);
    assert.equal(live[1], alias);
    paths.push(live[2]);
    if (live[2] === failedForm) return Promise.resolve(new Response("", { status: 404 }));
    if (live[2] === "metadata.json") return Promise.resolve(Response.json(invalid ? {} : metadata));
    return Promise.resolve(
      new Response(new Uint8Array(pack.assets.get(`a/${live[2]}`)), { headers: { "Content-Type": "image/png" } }),
    );
  };
  const art = createBoardArt({
    ...fake,
    ...options,
    fetchArt,
    staged: (key, family) => {
      assert.equal(key, row.key);
      staged.add(family);
    },
  });
  art.demand([row]);
  art.setVisible(true);
  art.setRoster([row], staged);
  return {
    art,
    fake,
    staged,
    paths,
    invalid: (v) => {
      invalid = v;
    },
    fail: (v) => {
      failedForm = v;
    },
  };
}
test("live ready matching coalesces and publishes only a complete decoded family", async (t) => {
  const { art, staged, paths } = fixture();
  t.after(() => art.dispose());
  await until(() => art.configured() && art.lookup(row.key, 1, 2)?.images[2]);
  await art.captureReady()([{ ...delivery, alias: "0000000000000000" }]);
  assert.equal(paths.length, 0);
  await art.captureReady()([delivery, delivery]);
  await until(() => staged.has(alias));
  await art.captureReady()([delivery]);
  assert.equal(paths.length, 5);
  assert.equal(art.lookup(row.key, 1, 2, alias).multiplier, 0.75);
  art.setRoster([], staged);
  assert.ok(art.lookup(row.key, 1, 2, alias).images[2]);
});
test("invalid live sidecar and partial PNG failures cannot stage and can retry", async (t) => {
  const f = fixture();
  t.after(() => f.art.dispose());
  await until(() => f.art.configured() && f.art.lookup(row.key, 1, 2)?.images[2]);
  f.invalid(true);
  await f.art.captureReady()([delivery]);
  await until(() => f.paths.length > 0);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(f.staged.size, 0);
  f.invalid(false);
  f.fail("3.png");
  await f.art.captureReady()([delivery]);
  await until(() => f.paths.includes("3.png"));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(f.staged.size, 0);
  f.fail(null);
  await f.art.captureReady()([delivery]);
  await until(() => f.staged.has(alias));
});

test("hide retires partial decoding, returns handles and demands a fresh candidate", async (t) => {
  const f = fixture();
  t.after(() => f.art.dispose());
  await until(() => f.art.configured() && f.art.lookup(row.key, 1, 2)?.images[2]);
  f.fake.holdDecode(true);
  await f.art.captureReady()([delivery]);
  await until(() => f.fake.held.length >= 3);
  const old = f.art.captureReady();
  f.art.setVisible(false);
  f.fake.holdDecode(false);
  for (const release of f.fake.held.splice(0)) release();
  await until(() => f.fake.counts.closed >= 3);
  assert.equal(f.staged.size, 0);
  f.art.setVisible(true);
  f.art.setRoster([row], f.staged);
  const before = f.paths.length;
  await old([delivery]);
  assert.equal(f.paths.length, before);
  await f.art.captureReady()([delivery]);
  await until(() => f.staged.has(alias));
});

test("a live candidate over the shared bitmap budget releases partial reservations", async (t) => {
  const cost = 16 * 16 * 4;
  const base = 640 * 360 * 4 + 2 * cost;
  const allowance = { budget: base + 2 * cost, bytes: 0 };
  const f = fixture({ allowance });
  t.after(() => f.art.dispose());
  await until(() => f.art.background() && f.art.lookup(row.key, 1, 2)?.images[2]);
  assert.equal(allowance.bytes, base);
  await f.art.captureReady()([delivery]);
  await until(() => f.paths.length >= 4);
  await until(() => allowance.bytes === base);
  assert.equal(f.staged.size, 0);
  f.art.dispose();
  assert.equal(allowance.bytes, 0);
});

test("reopen stages the same cached delivery only after retired decodes return their allowance", async (t) => {
  const cost = 16 * 16 * 4;
  const base = 640 * 360 * 4 + 2 * cost;
  const allowance = { budget: base + 4 * cost, bytes: 0 };
  const previous = fixture({ allowance });
  t.after(() => previous.art.dispose());
  await until(() => previous.art.background() && previous.art.lookup(row.key, 1, 2)?.images[2]);
  previous.fake.holdDecode(true);
  await previous.art.captureReady()([delivery]);
  await until(() => previous.fake.held.length >= 3);
  previous.art.dispose();
  const reopened = fixture({ allowance });
  t.after(() => reopened.art.dispose());
  await until(() => reopened.art.background() && reopened.art.lookup(row.key, 1, 2)?.images[2]);
  const retired = allowance.bytes - base;
  assert.ok(retired > 0, "retired reservations still count in the shared budget");
  await reopened.art.captureReady()([delivery]);
  await until(() => reopened.paths.length >= 4);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(allowance.bytes, base + retired);
  assert.equal(reopened.staged.size, 0);
  for (const release of previous.fake.held.splice(0)) release();
  await until(() => allowance.bytes === base);
  await reopened.art.captureReady()([delivery]);
  await until(() => reopened.staged.has(alias));
  const baseImage = reopened.art.lookup(row.key, 1, 2).images[1];
  const selectedImage = reopened.art.lookup(row.key, 1, 2, alias).images[1];
  assert.notEqual(baseImage, selectedImage);
  reopened.art.dispose();
  assert.equal(allowance.bytes, 0);
});

test("a base family named family remains revision-indexed and distinct from live routes", async (t) => {
  const pack = renderArtPack();
  const base = Number(BigInt(`0x${alias}`) % 2n) === 0 ? "a" : "b";
  const assets = new Map(
    [...pack.assets].map(([path, bytes]) => [
      path.startsWith(`${base}/`) ? `family/${path.split("/")[1]}` : path,
      bytes,
    ]),
  );
  const manifest = JSON.parse(assets.get("manifest.json").toString());
  manifest.default_families = manifest.default_families.map((name) => (name === base ? "family" : name));
  assets.set("manifest.json", Buffer.from(JSON.stringify(manifest)));
  const files = [...assets.keys()].sort().map((path) => ({
    path,
    bytes: assets.get(path).length,
    sha256: sha256(assets.get(path)),
  }));
  const index = { schema: 1, revision: computeRevision(files), files };
  const fake = artDouble({ index, assets });
  const art = createBoardArt(fake);
  t.after(() => art.dispose());
  art.demand([row]);
  art.setVisible(true);
  await until(() => art.lookup(row.key, 1, 2)?.images[2]);
  assert.ok(fake.counts.requests.includes(`${index.revision}/family/2.png`));
  assert.ok(!fake.counts.requests.includes("family/2.png"));
});
