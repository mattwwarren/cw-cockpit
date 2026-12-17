import assert from "node:assert/strict";
import { test } from "node:test";
import { createBoardArt } from "../public/features/board-art.js";
import { createBoardBitmapCache } from "../public/features/board-bitmap-cache.js";
import { bindArtIdentity } from "../public/lib/board/art-identity.js";
import { artDouble } from "./board-browser-art-fixtures.mjs";
import { renderArtPack } from "./replay/board-render-art.mjs";

async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("Board art did not settle");
}

const demand = { key: '["63","cockpit"]', ticketId: "63", client: "cockpit", from: 1, to: 2 };

test("visible demand pins a revision, deduplicates forms and keeps good bitmaps after a miss", async () => {
  const pack = renderArtPack();
  const fake = artDouble(pack);
  const { family } = await bindArtIdentity(demand.client, demand.ticketId, ["a", "b"]);
  fake.miss(`${family}/2.png`);
  const art = createBoardArt(fake);
  art.demand([demand, demand]);
  assert.equal(fake.counts.requests.length, 0);
  art.setVisible(true);
  await until(() => art.lookup(demand.key, 1, 2)?.images[1] && art.background());
  assert.equal(art.lookup(demand.key, 1, 2).images[2], undefined);
  const request = `${pack.index.revision}/${family}/2.png`;
  await until(() => fake.counts.requests.includes(request));
  art.demand([demand]);
  assert.equal(fake.counts.requests.filter((path) => path === request).length, 1);
  assert.equal(fake.counts.requests.filter((path) => path === "index.json").length, 1);
  art.dispose();
  assert.equal(fake.counts.closed, 2);
});

test("hide during decode closes stale bitmaps and reissues canceled still-needed forms", async () => {
  const fake = artDouble(renderArtPack());
  fake.holdDecode(true);
  let changes = 0;
  const art = createBoardArt({ ...fake, changed: () => changes++ });
  art.demand([demand]);
  art.setVisible(true);
  await until(() => fake.held.length === 3);
  assert.ok(fake.counts.decode <= 4);
  art.setVisible(false);
  assert.equal(fake.counts.aborted, 3);
  const before = changes;
  fake.holdDecode(false);
  for (const release of fake.held.splice(0)) release();
  await until(() => fake.counts.closed === 3);
  assert.equal(changes, before);
  art.setVisible(true);
  await until(() => art.lookup(demand.key, 1, 2)?.images[2] && art.background());
  art.dispose();
  assert.equal(fake.counts.closed, 6);
});

test("bitmap reservations share the same budget with ready handles", () => {
  const cache = createBoardBitmapCache({ budget: 16 });
  const reserve = cache.reserve("a", 16);
  assert.equal(cache.reserve("b", 1), null);
  let closed = 0;
  reserve({ close: () => closed++ }, true);
  assert.equal(cache.bytes, 16);
  cache.retain(new Set());
  assert.equal(cache.bytes, 0);
  assert.equal(closed, 1);
  const late = cache.reserve("c", 16);
  cache.dispose();
  late({ close: () => closed++ }, true);
  assert.equal(cache.bytes, 0);
  assert.equal(closed, 2);
});

test("PNG decode concurrency is bounded and oversized sprites are rejected before decode", async () => {
  const pack = renderArtPack();
  const { family } = await bindArtIdentity(demand.client, demand.ticketId, ["a", "b"]);
  const oversized = pack.assets.get(`${family}/0.png`);
  oversized.writeUInt32BE(257, 16);
  const fake = artDouble(pack);
  fake.holdDecode(true);
  const art = createBoardArt(fake);
  art.demand([demand, { ...demand, from: 0, to: 3 }, { ...demand, key: "other", ticketId: "64", from: 2, to: 3 }]);
  art.setVisible(true);
  await until(() => fake.held.length >= 4);
  assert.equal(fake.held.length, 4);
  assert.ok(fake.counts.requests.includes(`${pack.index.revision}/${family}/0.png`));
  art.dispose();
  for (const release of fake.held.splice(0)) release();
  await until(() => fake.counts.closed === 4);
});
