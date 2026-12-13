import assert from "node:assert/strict";
import { test } from "node:test";
import { BAND_BOTTOMS, BAND_TOPS, bodyAt, layoutFrame, rosterClientAt, tallyAt } from "../public/lib/board/layout.js";
import { ticket } from "./board-fixtures.mjs";

test("six stage bands and roster odd-width hit gaps", () => {
  assert.deepEqual(BAND_TOPS, [288, 255, 216, 168, 111, 40]);
  assert.deepEqual(BAND_BOTTOMS, [318, 288, 255, 216, 168, 111]);
  const clients = "abcdefg".split("").map((name) => ({ name }));
  const frame = layoutFrame([], { get: () => undefined }, clients);
  assert.deepEqual(
    frame.rosterStrip.map((c) => c.centerX),
    [82, 167, 252, 337, 422, 507, 592],
  );
  assert.equal(rosterClientAt(frame, 123), "a");
  assert.equal(rosterClientAt(frame, 124), null);
  assert.equal(rosterClientAt(frame, 125), "b");
});

test("crowded finalize placements expose stable overflow and half-open hit testing", () => {
  const items = Array.from({ length: 550 }, (_, i) =>
    ticket({ ticketId: String(i).padStart(3, "0"), stage: "finalize" }),
  );
  const frame = layoutFrame(items, { get: () => undefined }, [{ name: "cockpit" }]);
  assert.equal(frame.placements.length, 547);
  assert.equal(frame.overflow.length, 3);
  const first = frame.placements[0];
  assert.equal(bodyAt(frame, first.x, first.y), first);
  assert.equal(bodyAt(frame, first.x + first.px, first.y).ticketId, "054");
  assert.deepEqual(tallyAt(frame, 40, 40), []);
});

test("normal placement order is stable and tally lookup returns stage waiters", () => {
  const tickets = [
    ticket({ ticketId: "a", client: "z", status: "pending", stage: "impl", tier: 3 }),
    ticket({ ticketId: "b", client: "a", status: "pending", stage: "impl", tier: 3 }),
  ];
  const wait = new Map(tickets.map((t) => [t.key, { kind: "backlog", since: 0 }]));
  const frame = layoutFrame(tickets, { get: (key) => wait.get(key) }, [{ name: "z" }, { name: "a" }]);
  assert.equal(frame.placements.length, 0);
  assert.deepEqual(
    frame.backlog.map((x) => x.ticketId),
    ["a", "b"],
  );
  assert.deepEqual(
    frame.tallies[0].tickets.map((x) => x.ticketId),
    ["b", "a"],
  );
  assert.deepEqual(
    tallyAt(frame, 20, 180).map((x) => x.ticketId),
    ["b", "a"],
  );
  const visible = layoutFrame(tickets, { get: () => undefined }, []);
  assert.deepEqual(
    visible.placements.map((p) => p.ticketId),
    ["b", "a"],
  );
  assert.deepEqual(
    visible.placements.map((p) => p.x),
    [40, 340],
  );
});
