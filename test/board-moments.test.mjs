import assert from "node:assert/strict";
import { test } from "node:test";
import { rawTier } from "../public/lib/board/evolution.js";
import { identityOf, keyOf } from "../public/lib/board/identity.js";
import { BODY_SIZES, FIELD, tallyAnchor } from "../public/lib/board/layout.js";
import { createBoardStep, createReplayBoardStep } from "../public/lib/board/step.js";
import { board, clock, ticket } from "./board-fixtures.mjs";

const geometry = ({ x, y, px }) => ({ x, y, px });
const fillBand = (stage) =>
  Array.from({ length: FIELD.right - FIELD.left - BODY_SIZES[rawTier(stage)] + 1 }, (_, i) =>
    ticket({ ticketId: String(i), stage }),
  );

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
  const held = step.sample().poses.get(key);
  assert.equal(held?.flash, 1);
  assert.equal(held?.reveal, 0);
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

for (const releaseOffset of [0, 0.4, 1.1]) {
  test(`EVOLVE keeps its walk and whiteout with running release after ${releaseOffset}s`, () => {
    const time = clock(0);
    const step = createBoardStep({ now: time.now });
    const key = keyOf("63", "cockpit");
    const preEvolution = step.advance({ requestOrdinal: 1, board: board({ tickets: [ticket({ stage: "plan" })] }) });
    const oldPlacement = preEvolution.frame.placements[0];
    const start = 1;
    const whiteout = start + 0.8;
    const reveal = whiteout + 0.6;
    time.set(start);
    const started = step.advance({
      requestOrdinal: 2,
      board: board({ sequence: 2, tickets: [ticket({ status: releaseOffset === 0 ? "running" : "pending" })] }),
    });
    assert.equal(started.frame.poses.get(key).flash, 0);
    if (releaseOffset > 0) {
      time.set(start + releaseOffset);
      const before = step.sample().poses.get(key);
      const released = step.advance({ requestOrdinal: 3, board: board({ sequence: 3, tickets: [ticket()] }) });
      assert.deepEqual(released.frame.poses.get(key), before);
    }
    if (releaseOffset < 0.8) {
      time.set(start + 0.5);
      const walking = step.sample().poses.get(key);
      assert.equal(walking.flash, 0);
      assert.notDeepEqual(geometry(walking), geometry(oldPlacement));
      assert.notDeepEqual(geometry(walking), geometry(started.frame.placements[0]));
      time.set(whiteout);
      assert.equal(step.sample().poses.get(key).flash, 0);
    }
    time.set(whiteout + 0.4);
    const whitening = step.sample().poses.get(key);
    assert.ok(whitening.flash > 0 && whitening.flash < 1);
    assert.equal(whitening.reveal, 0);
    time.set(reveal);
    const white = step.sample().poses.get(key);
    assert.equal(white.flash, 1);
    assert.equal(white.reveal, 0);
    time.set(reveal + 0.3);
    const revealing = step.sample().poses.get(key);
    assert.ok(Math.abs(revealing.reveal - 0.5) < 1e-12);
    assert.equal(revealing.flash, 1 - revealing.reveal);
    time.set(reveal + 0.6);
    assert.equal(step.sample().poses.get(key), undefined);
  });
}

test("tally anchors use the stage raw tier", () => {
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

test("FOLD resumes the sampled SHIFT and keeps its tally target when placement returns through a gate", () => {
  const time = clock(0);
  const step = createReplayBoardStep({ now: time.now });
  const key = keyOf("63", "cockpit");
  const pending = ticket({ status: "pending" });
  const neighbor = ticket({ ticketId: "01" });
  step.advance({ requestOrdinal: 1, board: board({ tickets: [pending] }) });
  time.set(2.8);
  step.advance({ requestOrdinal: 2, board: board({ sequence: 2, tickets: [pending, neighbor] }) });
  time.set(3.05);
  const shift = step.sample().poses.get(key);
  assert.equal(shift.kind, "shift");
  const folding = step.advance({ requestOrdinal: 3, board: board({ sequence: 3, tickets: [pending, neighbor] }) });
  const fold = folding.frame.poses.get(key);
  assert.equal(fold.kind, "fold");
  assert.deepEqual(geometry(fold), geometry(shift));
  assert.equal(fold.spriteFrom, shift.spriteTo);
  time.set(3.35);
  const shrinking = step.sample().poses.get(key);
  const restored = step.advance({
    requestOrdinal: 4,
    board: board({ sequence: 4, tickets: [ticket({ status: "blocked_on_user" }), neighbor] }),
  });
  assert.ok(restored.frame.placements.some((p) => p.key === key));
  assert.equal(restored.frame.poses.get(key).kind, "fold");
  assert.deepEqual(geometry(restored.frame.poses.get(key)), geometry(shrinking));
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

for (const [interruptAt, tier] of [
  [3.7, 3],
  [3.8, 0],
]) {
  test(`DEVOLVE interrupted at ${interruptAt}s carries its sampled geometry and sprite into EVOLVE`, () => {
    const time = clock(0);
    const step = createBoardStep({ now: time.now });
    const key = keyOf("63", "cockpit");
    const egg = ticket({ stage: "plan", status: "pending" });
    step.advance({ requestOrdinal: 1, board: board({ tickets: [ticket()] }) });
    time.set(3.1);
    const devolving = step.advance({ requestOrdinal: 2, board: board({ sequence: 2, tickets: [egg] }) });
    time.set(3.3);
    const neighbor = ticket({ ticketId: "01", stage: "plan", status: "pending" });
    const repacked = step.advance({ requestOrdinal: 3, board: board({ sequence: 3, tickets: [egg, neighbor] }) });
    assert.notEqual(repacked.frame.placements.find((p) => p.key === key).x, devolving.frame.placements[0].x);
    time.set(interruptAt);
    const outgoing = step.sample().poses.get(key);
    assert.equal(outgoing.kind, "devolve");
    assert.deepEqual([outgoing.spriteFrom, outgoing.spriteTo], [tier, tier]);
    assert.notEqual(outgoing.x, devolving.frame.placements[0].x);
    const replaced = step.advance({
      requestOrdinal: 4,
      board: board({ sequence: 4, tickets: [ticket({ status: "pending" }), neighbor] }),
    });
    const incoming = replaced.frame.poses.get(key);
    assert.equal(incoming.kind, "evolve");
    assert.deepEqual(geometry(incoming), geometry(outgoing));
    assert.equal(incoming.spriteFrom, outgoing.spriteTo);
  });
}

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
    board: board({ sequence: 3, tickets: [ticket({ ...base, recommend: "PEEK" })] }),
  });
  const identity = identityOf(base);
  assert.deepEqual(changed.transition.events, [
    { type: "conditionChanged", ...identity, fromCondition: "content", toCondition: "agitated" },
  ]);
  assert.deepEqual(changed.frame.backlog, [identity]);
  assert.deepEqual(changed.frame.placements, []);
  assert.equal(changed.frame.poses.get(key), undefined);
  assert.deepEqual(changed.frame.poses.values(), []);
  time.set(4.4);
  assert.equal(step.sample().poses.get(key), undefined);
  time.set(4.8);
  assert.equal(step.sample().poses.get(key), undefined);
});

test("an overflow pulse appears at its elapsed phase when the ticket gains placement", () => {
  const time = clock(0);
  const step = createBoardStep({ now: time.now });
  const key = keyOf("Z", "cockpit");
  const fillers = fillBand("impl");
  const initial = ticket({ ticketId: "Z" });
  const critical = ticket({ ...initial, recommend: "STOP" });
  step.advance({ requestOrdinal: 1, board: board({ tickets: [...fillers, initial] }) });
  time.set(1);
  const changed = step.advance({
    requestOrdinal: 2,
    board: board({ sequence: 2, tickets: [...fillers, critical] }),
  });
  const event = {
    type: "conditionChanged",
    ...identityOf(critical),
    fromCondition: "content",
    toCondition: "critical",
  };
  assert.deepEqual(changed.transition.events, [event]);
  assert.equal(changed.frame.overflow[0]?.key, key);
  assert.equal(changed.frame.poses.get(key), undefined);
  time.set(1.2);
  assert.deepEqual(step.sample().poses.values(), []);
  time.set(1.4);
  const restored = step.advance({
    requestOrdinal: 3,
    board: board({ sequence: 3, tickets: [...fillers.slice(1), critical] }),
  });
  const pose = restored.frame.poses.get(key);
  assert.equal(pose.kind, "pulse");
  assert.deepEqual(geometry(pose), geometry(restored.frame.placements.find((p) => p.key === key)));
  assert.ok(Math.abs(pose.ringColorT - 0.5) < 1e-12);
  assert.equal(pose.ringTo, "critical");
  time.set(1.8);
  assert.equal(step.sample().poses.get(key), undefined);
});

test("a departed overflow ticket retires its held EVOLVE and still earns a centre crown", () => {
  const time = clock(0);
  const step = createBoardStep({ now: time.now });
  const key = keyOf("Z", "cockpit");
  const fillers = fillBand("review");
  step.advance({ requestOrdinal: 1, board: board({ tickets: [...fillers, ticket({ ticketId: "Z" })] }) });
  time.set(1);
  const evolved = step.advance({
    requestOrdinal: 2,
    board: board({ sequence: 2, tickets: [...fillers, ticket({ ticketId: "Z", stage: "review", status: "pending" })] }),
  });
  assert.equal(evolved.frame.overflow[0]?.key, key);
  assert.equal(evolved.frame.poses.get(key).kind, "evolve");
  time.set(4);
  assert.equal(step.sample().poses.get(key).flash, 1);
  const departed = step.advance({
    requestOrdinal: 3,
    board: board({
      sequence: 3,
      tickets: fillers,
      terminalEvidence: [{ ticketId: "Z", client: "cockpit", status: "completed", disposition: "shipped" }],
    }),
  });
  assert.equal(departed.frame.poses.get(key), undefined);
  assert.equal(departed.frame.legends[0]?.key, key);
  assert.equal(departed.frame.legends[0]?.x, (FIELD.left + FIELD.right) / 2);
  time.set(7);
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
  assert.equal(departed.frame.legends[0]?.ageFraction, 0);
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
