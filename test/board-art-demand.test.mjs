import assert from "node:assert/strict";
import { test } from "node:test";
import { createArtDemand, eligibleArtRows } from "../public/features/board-art-demand.js";
import { createBoardStep } from "../public/lib/board/step.js";
import { board, clock, ticket } from "./board-fixtures.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));
function fixture() {
  const time = clock();
  const requests = [];
  const delivered = [];
  let entropy = 0;
  const demand = createArtDemand({
    now: time.now,
    query: "t=secret",
    random: (bytes) => bytes.fill(++entropy),
    fetchArt: (url, options) =>
      new Promise((resolve) => requests.push({ url, options, body: JSON.parse(options.body), resolve })),
    capture: () => (entries) => delivered.push(entries),
  });
  return { time, requests, delivered, demand };
}
const ready = { client: "cockpit", ticketId: "63", alias: "1234567890abcdef" };
test("one lowercase LAN lease renews, backs off and releases the retired epoch", async () => {
  const { time, requests, delivered, demand } = fixture();
  assert.equal(demand.service(false), Infinity);
  assert.equal(requests.length, 0);
  assert.equal(demand.service(true), 15);
  const first = requests[0];
  assert.equal(first.url, "/api/board-art/demand?t=secret");
  assert.equal(first.options.method, "POST");
  assert.match(first.body.lease, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  first.resolve(Response.json({ ready: [ready] }));
  await tick();
  assert.deepEqual(delivered, [[ready]]);
  time.set(15);
  demand.service(true);
  assert.deepEqual(requests[1].body, first.body);
  requests[1].resolve(new Response("", { status: 429 }));
  await tick();
  time.set(29);
  assert.equal(demand.service(true), 30);
  time.set(30);
  demand.service(true);
  demand.service(false);
  assert.deepEqual(requests[3].body, { lease: first.body.lease, visible: false });
  demand.service(true);
  assert.notEqual(requests[4].body.lease, first.body.lease);
  requests[2].resolve(Response.json({ ready: [ready] }));
  await tick();
  assert.equal(delivered.length, 1);
  assert.deepEqual(requests[5].body, requests[3].body);
});
test("timed out renewal retires the lease and retries after backoff", async () => {
  const { time, requests, demand, delivered } = fixture();
  demand.service(true);
  time.set(15);
  assert.equal(demand.service(true), 30);
  assert.equal(requests[1].body.visible, false);
  time.set(30);
  demand.service(true);
  assert.notEqual(requests[2].body.lease, requests[0].body.lease);
  requests[0].resolve(Response.json({ ready: [ready] }));
  await tick();
  assert.equal(delivered.length, 0);
  assert.equal(requests[3].body.visible, false);
});
test("only paired latest settlements authorize a nonempty active roster", () => {
  const step = createBoardStep({ now: () => 0 });
  const payload = board({ tickets: [ticket()] });
  const frame = () => step.advance({ requestOrdinal: payload.sequence++, board: payload }).frame;
  assert.deepEqual(eligibleArtRows(frame()), []);
  for (const name of ["tasks", "peek"]) payload.latestSettlements[name] = { ...payload.sources[name] };
  assert.equal(eligibleArtRows(frame()).length, 1);
});

test("malformed ready responses back off and do not deliver partial results", async () => {
  const { time, requests, delivered, demand } = fixture();
  demand.service(true);
  requests[0].resolve(Response.json({ ready: [ready, { ...ready, alias: "ABCDEF" }] }));
  await tick();
  assert.equal(delivered.length, 0);
  time.set(15);
  demand.service(true);
  requests[1].resolve(Response.json({ ready: [ready] }));
  await tick();
  assert.deepEqual(delivered, [[ready]]);
  demand.service(false);
});
