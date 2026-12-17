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

test("reopening with a held decode keeps its reservation until the late bitmap closes", async () => {
  const allowance = { budget: 640 * 360 * 4 + 16 * 16 * 4, bytes: 0 };
  const previous = artDouble(renderArtPack());
  previous.holdDecode(true);
  const old = createBoardArt({ ...previous, allowance });
  old.setVisible(true);
  await until(() => previous.held.length === 1);
  old.dispose();

  const next = artDouble(renderArtPack());
  const reopened = createBoardArt({ ...next, allowance });
  reopened.demand([{ ...demand, to: 1 }]);
  reopened.setVisible(true);
  await until(() => reopened.lookup(demand.key, 1, 1)?.images[1]);
  assert.equal(next.counts.decode, 1);
  assert.equal(reopened.background(), undefined);
  assert.equal(previous.counts.closed, 0);

  previous.held.shift()();
  await until(() => reopened.background());
  assert.equal(previous.counts.closed, 1);
  assert.equal(next.counts.requests.filter((path) => path.endsWith("/background.png")).length, 2);
  assert.equal(next.counts.requests.filter((path) => path === "index.json").length, 1);
  reopened.dispose();
  assert.equal(next.counts.closed, 2);
  assert.equal(allowance.bytes, 0);
});

test("each retired release admits only the replacement forms it can fund", async (t) => {
  const allowance = { budget: 640 * 360 * 4 + 3 * 16 * 16 * 4, bytes: 0 };
  const pack = renderArtPack();
  const needs = [demand, { ...demand, from: 3, to: 3 }];
  const previous = artDouble(pack);
  previous.holdDecode(true);
  const old = createBoardArt({ ...previous, allowance });
  t.after(() => old.dispose());
  old.demand(needs);
  old.setVisible(true);
  await until(() => previous.held.length === 4);
  previous.held.shift()();
  await until(() => old.background());
  old.dispose();

  const next = artDouble(pack);
  const reopened = createBoardArt({ ...next, allowance });
  t.after(() => reopened.dispose());
  reopened.demand(needs);
  reopened.setVisible(true);
  const spriteRequests = () => next.counts.requests.filter((path) => /\/[123]\.png$/.test(path));
  await until(() => reopened.background() && spriteRequests().length === 3);
  for (let released = 1; released <= 3; released++) {
    previous.held.shift()();
    await until(() => next.counts.decode === released + 1);
    assert.equal(spriteRequests().length, 3 + released, "only capacity-backed requests can retry");
  }
  await until(() => [1, 2, 3].every((form) => reopened.lookup(demand.key, form, form)?.images[form]));
  reopened.dispose();
  assert.equal(allowance.bytes, 0);
});

test("a smaller replacement can claim the first release while a larger one stays parked", () => {
  const allowance = { budget: 24, bytes: 0 };
  const old = createBoardBitmapCache({ allowance });
  const first = old.reserve("first", 8);
  const second = old.reserve("second", 16);
  old.dispose();

  const reopened = createBoardBitmapCache({ allowance });
  const grants = new Map();
  reopened.waitForRelease("large", 16, (grant) => grants.set("large", grant));
  reopened.waitForRelease("small", 8, (grant) => grants.set("small", grant));
  reopened.waitForRelease("too large once small commits", 20, (grant) => grants.set("unfunded", grant));
  first();
  assert.deepEqual([...grants.keys()], ["small"]);
  assert.equal(reopened.bytes, 24);
  grants.get("small")({ close() {} }, true);
  assert.equal(grants.get("unfunded"), null);
  second();
  assert.deepEqual([...grants.keys()], ["small", "unfunded", "large"]);
  grants.get("large")();
  reopened.dispose();
  assert.equal(allowance.bytes, 0);
});

test("ready bitmap eviction grants a waiting reopen while the old decode is still pending", () => {
  const allowance = { budget: 24, bytes: 0 };
  const old = createBoardBitmapCache({ allowance });
  const finishOld = old.reserve("old decode", 8);
  old.dispose();

  const reopened = createBoardBitmapCache({ allowance });
  let closed = 0;
  reopened.reserve("kept", 16)({ close: () => closed++ }, true);
  let retry;
  assert.ok(reopened.waitForRelease("waiting", 8, (grant) => (retry = grant)));
  assert.equal(retry, undefined);
  reopened.retain(new Set());
  assert.equal(closed, 1);
  assert.equal(typeof retry, "function", "eviction grants the retry synchronously");
  assert.equal(allowance.bytes, 16, "both the old decode and the grant are still charged");
  finishOld();
  retry();
  reopened.dispose();
  assert.equal(allowance.bytes, 0);
});

test("an ordinary live reservation can fund one waiting retry when it settles", () => {
  const cache = createBoardBitmapCache({ budget: 24 });
  const finish = cache.reserve("active decode", 24);
  const grants = [];
  assert.ok(cache.waitForRelease("waiting", 8, (grant) => grants.push(grant)));
  assert.deepEqual(grants, []);
  finish();
  assert.equal(grants.length, 1);
  assert.equal(typeof grants[0], "function");
  grants[0]({ close() {} }, true);
  assert.equal(
    cache.waitForRelease("over budget", 24, () => assert.fail("unexpected retry")),
    null,
  );
  cache.retain(new Set());
  assert.equal(grants.length, 1);
  cache.dispose();
  assert.equal(cache.bytes, 0);
});

test("a failed retry passes its shared allowance to another wanted form", async (t) => {
  const cost = 16 * 16 * 4;
  const allowance = { budget: 640 * 360 * 4 + cost, bytes: 0 };
  const old = createBoardBitmapCache({ allowance });
  const release = old.reserve("old form", cost);
  old.dispose();

  const fake = artDouble(renderArtPack());
  const requests = (form) => fake.counts.requests.filter((path) => path.endsWith(`/${form}.png`));
  const art = createBoardArt({ ...fake, allowance });
  t.after(() => art.dispose());
  art.demand([demand]);
  art.setVisible(true);
  await until(() => art.background() && requests(1).length === 1 && requests(2).length === 1);
  const winner = fake.counts.requests
    .find((path) => /\/[12]\.png$/.test(path))
    .split("/")
    .at(-1)[0];
  const other = winner === "1" ? 2 : 1;
  fake.miss(requests(winner)[0].split("/").slice(1).join("/"));
  release();
  await until(() => art.lookup(demand.key, 1, 2)?.images[other]);
  assert.equal(requests(winner).length, 2);
  assert.equal(requests(other).length, 2);
  art.dispose();
  assert.equal(allowance.bytes, 0);
});

test("hiding returns a retry claim and the resumed form can wait for another retired decode", async (t) => {
  const cost = 16 * 16 * 4;
  const backgroundCost = 640 * 360 * 4;
  const allowance = { budget: backgroundCost + 2 * cost, bytes: 0 };
  const pack = renderArtPack();
  const previous = artDouble(pack);
  previous.holdDecode(true);
  const old = createBoardArt({ ...previous, allowance });
  t.after(() => {
    old.dispose();
    for (const release of previous.held.splice(0)) release();
  });
  old.demand([demand]);
  old.setVisible(true);
  await until(() => previous.held.length === 3);
  previous.held.shift()();
  await until(() => old.background());
  old.dispose();

  const fake = artDouble(pack);
  let finishFetch;
  let heldPath;
  let aborted = false;
  const art = createBoardArt({
    ...fake,
    allowance,
    fetchArt: async (url, options) => {
      if (heldPath && url.includes(heldPath) && !finishFetch) {
        options.signal.addEventListener("abort", () => (aborted = true), { once: true });
        await new Promise((resolve) => {
          finishFetch = resolve;
        });
      }
      return fake.fetchArt(url, options);
    },
  });
  t.after(() => art.dispose());
  art.demand([demand]);
  art.setVisible(true);
  const forms = () => fake.counts.requests.filter((path) => /\/[12]\.png$/.test(path));
  await until(() => art.background() && forms().length === 2);
  [heldPath] = forms();
  const held = Number(heldPath.split("/").at(-1)[0]);
  const other = held === 1 ? 2 : 1;
  previous.held.shift()();
  await until(() => finishFetch);
  assert.equal(allowance.bytes, backgroundCost + 2 * cost);
  art.setVisible(false);
  assert.ok(aborted);
  assert.equal(allowance.bytes, backgroundCost + cost);
  art.setVisible(true);
  await until(() => art.lookup(demand.key, 1, 2)?.images[other]);
  finishFetch();
  await until(() => forms().filter((path) => path === heldPath).length === 3);
  assert.equal(art.lookup(demand.key, 1, 2)?.images[held], undefined);
  previous.held.shift()();
  await until(() => art.lookup(demand.key, 1, 2)?.images[held]);
  assert.equal(forms().filter((path) => path === heldPath).length, 4);
  assert.equal(fake.counts.decode, 3);
  assert.equal(previous.counts.closed, 3);
  art.dispose();
  assert.equal(allowance.bytes, 0);
});

test("PNG decode concurrency is bounded and oversized sprites are rejected before decode", async () => {
  const pack = renderArtPack();
  const { family } = await bindArtIdentity(demand.client, demand.ticketId, ["a", "b"]);
  const oversized = pack.assets.get(`${family}/0.png`);
  oversized.writeUInt32BE(257, 16);
  const fake = artDouble(pack);
  fake.holdDecode(true);
  const art = createBoardArt(fake);
  const first = [demand, { ...demand, from: 0, to: 3 }];
  art.demand(first);
  art.setVisible(true);
  await until(() => fake.counts.requests.includes(`${pack.index.revision}/${family}/0.png`));
  art.demand([...first, { ...demand, key: "other", ticketId: "64", from: 2, to: 3 }]);
  await until(() => fake.held.length >= 4);
  assert.equal(fake.held.length, 4);
  art.dispose();
  for (const release of fake.held.splice(0)) release();
  await until(() => fake.counts.closed === 4);
});
