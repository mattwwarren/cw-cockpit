import assert from "node:assert/strict";
import { test } from "node:test";
import { createFeed } from "../cw_feed.mjs";
import { clock } from "./board-fixtures.mjs";
import { fakeRun } from "./cw-captures.mjs";

test("rail projection shares the refresh and retains full history", async (t) => {
  const time = clock(1000);
  const history = Array.from({ length: 1000 }, (_, i) => ({
    ticket_id: String(i),
    client: "cockpit",
    status: "completed",
    disposition: "shipped",
  }));
  let fail = false;
  const { run, calls } = fakeRun({
    tasks: () => history,
    peek: () => {
      if (fail) throw new Error("peek unavailable");
      return [];
    },
    status: () => ({ cockpit: { pending: 0, needs_attn: 0 } }),
    sessions: () => [],
  });
  const feed = createFeed({ run, now: time.now, intervalMs: 20 });
  const settled = [];
  feed.onRosterSettlement((name) => settled.push(name));
  const [cached, rail, full] = await Promise.all([
    feed.getRail(),
    feed.getRail({ wait: true }),
    feed.get({ wait: true }),
  ]);
  assert.equal(cached.ready, false);
  const { board, ...rest } = full;
  assert.deepEqual(rail, rest);
  assert.equal(board.terminalEvidence.length, history.length);
  assert.equal(new Set(board.terminalEvidence.map((row) => row.ticketId)).size, history.length);
  assert.equal(calls.length, 4);
  assert.equal(new Set(calls).size, 4);
  assert.equal(settled.length, 2);
  const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
  t.diagnostic(`Full ${bytes(full)} bytes; rail ${bytes(rail)} bytes`);
  assert.ok(bytes(rail) < bytes(full) / 100);

  time.advance(21);
  fail = true;
  await feed.getRail({ wait: true });
  assert.equal(feed.snapshot().board.latestSettlements.peek.ok, false);
  fail = false;
  for (let i = 0; i < 3; i++) {
    time.advance(21);
    await feed.getRail({ wait: true });
  }
  const recovered = await feed.get({ wait: true });
  assert.ok(recovered.board.sequence >= board.sequence + 3);
  assert.equal(recovered.board.latestSettlements.peek.ok, true);
  assert.deepEqual(recovered.board.terminalEvidence, board.terminalEvidence);
  assert.equal(calls.length, 20);
  assert.equal(settled.length, 10);
});
