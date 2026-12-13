import assert from "node:assert/strict";
import { test } from "node:test";
import { createBoardStep, createReplayBoardStep } from "../public/lib/board/step.js";
import { board, clock, ticket } from "./board-fixtures.mjs";

test("frames expose immutable keyed poses and interactions", () => {
  const time = clock(0);
  const step = createBoardStep({ now: time.now });
  const first = step.advance({
    requestOrdinal: 1,
    board: board({ tickets: [ticket({ ticketId: "A", stage: "plan" })] }),
  });
  assert.equal(typeof first.frame.poses.get, "function");
  assert.deepEqual(first.frame.poses.values(), []);
  const second = step.advance({
    requestOrdinal: 2,
    board: board({ sequence: 2, tickets: [ticket({ ticketId: "A", stage: "impl" })] }),
  });
  assert.equal(second.frame.poses.get(JSON.stringify(["A", "cockpit"])).kind, "evolve");
  assert.equal(Object.isFrozen(second.frame.poses.values()[0]), true);
  assert.deepEqual(second.frame.interactions, []);
});

test("EVOLVE applies current status tiers and waits for a running poll before reveal", () => {
  const time = clock(0);
  const step = createBoardStep({ now: time.now });
  step.advance({ requestOrdinal: 1, board: board({ tickets: [ticket({ stage: "plan", status: "running" })] }) });
  time.set(1);
  const pending = step.advance({
    requestOrdinal: 2,
    board: board({ sequence: 2, tickets: [ticket({ stage: "impl", status: "pending" })] }),
  });
  const key = JSON.stringify(["63", "cockpit"]);
  assert.equal(pending.frame.poses.get(key).spriteFrom, 0);
  assert.equal(pending.frame.poses.get(key).spriteTo, 3);
  time.set(3);
  assert.deepEqual(
    { flash: step.sample().poses.get(key).flash, reveal: step.sample().poses.get(key).reveal },
    { flash: 1, reveal: 0 },
  );
  time.set(4);
  const running = step.advance({
    requestOrdinal: 3,
    board: board({ sequence: 3, tickets: [ticket({ stage: "impl", status: "running" })] }),
  });
  assert.equal(running.frame.poses.get(key).reveal, 0);
  time.set(4.3);
  assert.ok(step.sample().poses.get(key).reveal > 0);
  time.set(4.6);
  assert.equal(step.sample().poses.get(key), undefined);
});

test("tally anchors use the stage raw tier", async () => {
  const { tallyAnchor } = await import("../public/lib/board/layout.js");
  assert.deepEqual(tallyAnchor("plan"), { x: 20, y: 235, px: 0 });
});

test("UNFOLD resumes a sampled FOLD and falls back to its zero-size tally anchor at expiry", () => {
  const run = (exitAt) => {
    const time = clock(0);
    const step = createReplayBoardStep({ now: time.now });
    const key = JSON.stringify(["63", "cockpit"]);
    const pending = ticket({ stage: "impl", status: "pending" });
    step.advance({ requestOrdinal: 1, board: board({ tickets: [pending] }) });
    time.set(3.1);
    const folding = step.advance({ requestOrdinal: 2, board: board({ sequence: 2, tickets: [pending] }) });
    assert.equal(folding.frame.poses.get(key).kind, "fold");
    time.set(exitAt);
    const unfolding = step.advance({
      requestOrdinal: 3,
      board: board({ sequence: 3, tickets: [ticket({ stage: "impl", status: "running" })] }),
    });
    return { frame: unfolding.frame, key, time };
  };
  const resumed = run(3.4);
  assert.equal(resumed.frame.poses.get(resumed.key).kind, "unfold");
  assert.equal(resumed.frame.poses.get(resumed.key).px, 17);
  assert.equal(resumed.frame.poses.get(resumed.key).visible, true);
  const expired = run(3.7);
  assert.deepEqual(
    {
      x: expired.frame.poses.get(expired.key).x,
      y: expired.frame.poses.get(expired.key).y,
      px: expired.frame.poses.get(expired.key).px,
    },
    { x: 20, y: 192, px: 0 },
  );
  assert.equal(expired.frame.poses.get(expired.key).visible, false);
});

test("DEVOLVE uses its jolt, critical window, and half-duration hard swap", () => {
  const time = clock(0);
  const step = createBoardStep({ now: time.now });
  const key = JSON.stringify(["63", "cockpit"]);
  step.advance({ requestOrdinal: 1, board: board({ tickets: [ticket({ stage: "impl" })] }) });
  time.set(1);
  const started = step.advance({
    requestOrdinal: 2,
    board: board({ sequence: 2, tickets: [ticket({ stage: "plan", status: "pending" })] }),
  });
  assert.equal(started.frame.poses.get(key).kind, "devolve");
  assert.deepEqual([started.frame.poses.get(key).spriteFrom, started.frame.poses.get(key).spriteTo], [3, 3]);
  assert.equal(started.frame.poses.get(key).ringOverride, "critical");
  time.set(1.3);
  assert.equal(step.sample().poses.get(key).ringOverride, null);
  time.set(1.699);
  assert.equal(step.sample().poses.get(key).spriteFrom, 3);
  time.set(1.7);
  const swapped = step.sample().poses.get(key);
  assert.equal(swapped.spriteFrom, 0);
  assert.equal(swapped.spriteTo, 0);
  time.set(2.4);
  assert.equal(step.sample().poses.get(key), undefined);
});

test("condition pulses remain private without a body or placement and expire on their own clock", () => {
  const time = clock(0);
  const step = createReplayBoardStep({ now: time.now });
  const key = JSON.stringify(["63", "cockpit"]);
  const base = ticket({ status: "pending", stage: "impl" });
  step.advance({ requestOrdinal: 1, board: board({ tickets: [base] }) });
  time.set(3.1);
  step.advance({ requestOrdinal: 2, board: board({ sequence: 2, tickets: [base] }) });
  time.set(3.7);
  assert.equal(step.sample().poses.get(key), undefined);
  time.set(4);
  const changed = step.advance({
    requestOrdinal: 3,
    board: board({ sequence: 3, tickets: [ticket({ ...base, condition: "agitated" })] }),
  });
  assert.equal(changed.frame.poses.get(key), undefined);
  assert.equal(
    changed.frame.poses.values().some((pose) => pose.key === key),
    false,
  );
  time.set(4.4);
  assert.equal(step.sample().poses.get(key), undefined);
  time.set(4.8);
  assert.equal(step.sample().poses.get(key), undefined);
});

test("an EVOLVED event publishes one canonical prior same-tier interaction", () => {
  const time = clock(0);
  const step = createBoardStep({ now: time.now });
  const origin = ticket({ ticketId: "B", stage: "plan" });
  const neighbor = ticket({ ticketId: "A", stage: "plan" });
  step.advance({ requestOrdinal: 1, board: board({ tickets: [origin, neighbor] }) });
  time.set(1);
  const next = step.advance({
    requestOrdinal: 2,
    board: board({ sequence: 2, tickets: [ticket({ ticketId: "B", stage: "impl" }), neighbor] }),
  });
  assert.equal(next.frame.interactions.length, 1);
  const [interaction] = next.frame.interactions;
  assert.deepEqual(interaction.pair, [
    ["A", "cockpit"],
    ["B", "cockpit"],
  ]);
  assert.equal(interaction.progress, 0);
  time.set(1.4);
  assert.equal(step.sample().interactions.length, 0);
});

test("appearance, departure and repack events use hatch, crown, sink and shift poses", () => {
  const time = clock(0);
  const hatch = createBoardStep({ now: time.now });
  hatch.advance({ requestOrdinal: 1, board: board() });
  time.set(1);
  const appeared = hatch.advance({ requestOrdinal: 2, board: board({ sequence: 2, tickets: [ticket()] }) });
  assert.equal(appeared.frame.poses.get('["63","cockpit"]').kind, "hatch");

  const crownTime = clock(0);
  const crown = createBoardStep({ now: crownTime.now });
  crown.advance({ requestOrdinal: 1, board: board({ tickets: [ticket()] }) });
  crownTime.set(1);
  const departed = crown.advance({
    requestOrdinal: 2,
    board: board({
      sequence: 2,
      terminalEvidence: [{ ticketId: "63", client: "cockpit", status: "completed", disposition: "shipped" }],
    }),
  });
  assert.equal(departed.frame.poses.get('["63","cockpit"]').kind, "ascend");
  assert.deepEqual(departed.frame.legends, []);
  crownTime.set(3);
  assert.equal(crown.sample().poses.get('["63","cockpit"]'), undefined);
  assert.equal(crown.sample().legends[0].ageFraction, 2 / 90);

  const sinkTime = clock(0);
  const sink = createBoardStep({ now: sinkTime.now });
  sink.advance({ requestOrdinal: 1, board: board({ tickets: [ticket()] }) });
  sinkTime.set(1);
  assert.equal(
    sink.advance({ requestOrdinal: 2, board: board({ sequence: 2 }) }).frame.poses.get('["63","cockpit"]').kind,
    "sink",
  );

  const shiftTime = clock(0);
  const shift = createBoardStep({ now: shiftTime.now });
  shift.advance({
    requestOrdinal: 1,
    board: board({ tickets: [ticket({ ticketId: "B" }), ticket({ ticketId: "C" })] }),
  });
  shiftTime.set(1);
  const repacked = shift.advance({
    requestOrdinal: 2,
    board: board({
      sequence: 2,
      tickets: [ticket({ ticketId: "A" }), ticket({ ticketId: "B" }), ticket({ ticketId: "C" })],
    }),
  });
  assert.equal(repacked.frame.poses.get('["B","cockpit"]').kind, "shift");
});
