import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { keyOf } from "../public/lib/board/identity.js";
import { roundEven } from "../public/lib/board/idle.js";
import { BODY_SIZES, FIELD, tallyAnchor } from "../public/lib/board/layout.js";
import { createBoardStep, createReplayBoardStep } from "../public/lib/board/step.js";
import { board, clock, ticket } from "./board-fixtures.mjs";

const exec = promisify(execFile);
const entry = fileURLToPath(new URL("./replay/board-moments.mjs", import.meta.url));
test("replay output is stable across processes and row order", async () => {
  const args = [entry];
  const [first, second, reversed] = await Promise.all([
    exec(process.execPath, args),
    exec(process.execPath, args),
    exec(process.execPath, [entry, "--reverse-rows"]),
  ]);
  assert.equal(first.stdout, second.stdout);
  assert.equal(first.stdout, reversed.stdout);
  const frames = JSON.parse(first.stdout);
  assert.equal(frames.length, 63);
  assert.deepEqual(Object.keys(frames[0]), [
    "now",
    "sequence",
    "placements",
    "backlog",
    "poses",
    "interactions",
    "legends",
  ]);
  assert.deepEqual(
    frames.map(({ now, sequence }) => [now, sequence]),
    Array.from({ length: 7 }, (_, poll) =>
      Array.from({ length: 9 }, (_, offset) => [poll * 2.25 + offset * 0.25, poll + 1]),
    ).flat(),
  );
  assert.deepEqual(
    frames.map((x) => x.sequence),
    Array.from({ length: 7 }, (_, i) => Array(9).fill(i + 1)).flat(),
  );
  const at = (seconds) => frames.find((frame) => frame.now === seconds);
  const pose = (frame, id) => frame.poses.find((item) => item.ticketId === id);
  const placement = (frame, id) => frame.placements.find((item) => item.ticketId === id);
  assert.equal(placement(at(0), "CH-1").tier, 2);
  assert.deepEqual([pose(at(2.25), "CH-1").spriteFrom, pose(at(2.25), "CH-1").spriteTo], [0, 3]);
  assert.equal(pose(at(2.5), "CH-1").kind, "evolve");
  assert.ok(Math.abs(pose(at(3.25), "CH-1").flash - 1 / 3) < Number.EPSILON * 2);
  assert.deepEqual([pose(at(4.25), "CH-1").flash, pose(at(4.25), "CH-1").reveal], [1, 0]);
  assert.deepEqual([pose(at(4.5), "CH-1").flash, pose(at(4.5), "CH-1").reveal], [1, 0]);
  assert.equal(pose(at(4.75), "CH-1").reveal, 5 / 12);
  assert.equal(pose(at(5), "CH-1").reveal, 5 / 6);
  assert.equal(pose(at(5.25), "CH-1"), undefined);
  assert.ok(!at(9).backlog.some((row) => row.ticketId === "LC-1"));
  assert.ok(!at(11.25).placements.some((row) => row.ticketId === "LC-1"));
  assert.equal(pose(at(11.25), "LC-1").kind, "fold");
  assert.equal(pose(at(13.5), "LC-1").kind, "unfold");
  assert.deepEqual([pose(at(13.5), "LC-1").x, pose(at(13.5), "LC-1").y, pose(at(13.5), "LC-1").px], [20, 139, 0]);
});

function overflowReplay() {
  const time = clock();
  const step = createReplayBoardStep({ now: time.now });
  const capacity = FIELD.right - FIELD.left - BODY_SIZES[3] + 1;
  const fillers = Array.from({ length: capacity }, (_, i) => ticket({ ticketId: String(i) }));
  let sequence = 0;
  return {
    key: keyOf("Z", "cockpit"),
    fillers,
    poll(at, tickets) {
      time.set(at);
      sequence += 1;
      return step.advance({ requestOrdinal: sequence, board: board({ sequence, tickets }) }).frame;
    },
    sample(at) {
      time.set(at);
      return step.sample();
    },
  };
}

test("a visible HATCH keeps its sampled geometry and timing when the band repacks", () => {
  const time = clock();
  const step = createBoardStep({ now: time.now });
  const key = keyOf("Z", "cockpit");
  const arriving = ticket({ ticketId: "Z" });
  step.advance({ requestOrdinal: 1, board: board() });
  time.set(1);
  const initial = step.advance({ requestOrdinal: 2, board: board({ sequence: 2, tickets: [arriving] }) });
  const origin = initial.frame.placements[0];
  const repackAt = 1.25;
  const expiresAt = 2.2;
  time.set(repackAt);
  const before = step.sample().poses.get(key);
  assert.equal(before.visible, true);
  assert.ok(before.flash > 0);
  const repacked = step.advance({
    requestOrdinal: 3,
    board: board({ sequence: 3, tickets: [ticket({ ticketId: "A" }), arriving] }),
  });
  const target = repacked.frame.placements.find((p) => p.key === key);
  assert.notEqual(origin.x, target.x);
  assert.notEqual(origin.y, target.y);
  assert.equal(before.kind, "hatch");
  assert.deepEqual(repacked.frame.poses.get(key), before);

  time.set(1.75);
  const moving = step.sample().poses.get(key);
  const travel = (time.now() - repackAt) / (expiresAt - repackAt);
  assert.deepEqual(
    [moving.x, moving.y, moving.px, moving.flash],
    [roundEven(before.x + (target.x - before.x) * travel), roundEven(before.y + (target.y - before.y) * travel), 21, 0],
  );
  time.set(expiresAt);
  assert.equal(step.sample().poses.get(key), undefined);
});

test("an overflow HATCH uses the opening slot as its origin and keeps its elapsed growth", () => {
  const { key, fillers, poll } = overflowReplay();
  const arriving = ticket({ ticketId: "Z" });
  poll(0, fillers);
  const overflow = poll(1, [...fillers, arriving]);
  assert.equal(overflow.overflow[0]?.key, key);
  assert.equal(overflow.poses.get(key)?.visible, false);
  assert.deepEqual([overflow.poses.get(key).spriteFrom, overflow.poses.get(key).spriteTo], [3, 3]);
  const restored = poll(1.6, [...fillers.slice(1), arriving]);
  const placement = restored.placements.find((p) => p.key === key);
  const hatch = restored.poses.get(key);
  assert.equal(hatch.kind, "hatch");
  assert.deepEqual([hatch.x, hatch.y, hatch.px], [placement.x, placement.y, placement.px / 2]);
  assert.deepEqual([hatch.spriteFrom, hatch.spriteTo], [placement.tier, placement.tier]);

  const repacked = poll(1.875, [...fillers.slice(10), arriving]);
  assert.notEqual(repacked.placements.find((p) => p.key === key).x, placement.x);
  const moved = repacked.poses.get(key);
  const progress = 0.875 / 1.2;
  assert.deepEqual([moved.x, moved.y, moved.px], [placement.x, placement.y, roundEven(placement.px * progress)]);
});

test("a placed HATCH resumes from its sampled pose when a slot reopens", () => {
  const { key, fillers, poll, sample } = overflowReplay();
  const arriving = ticket({ ticketId: "Z" });
  poll(0, fillers.slice(1));
  const initial = poll(1, [...fillers.slice(1), arriving]);
  const origin = initial.placements.find((p) => p.key === key);
  assert.ok(origin);
  assert.equal(poll(1.125, [...fillers, arriving]).overflow[0]?.key, key);

  const reopenAt = 1.25;
  const expiresAt = 2.2;
  const before = sample(reopenAt).poses.get(key);
  assert.equal(before.kind, "hatch");
  assert.ok(before.flash > 0);
  const restored = poll(reopenAt, [...fillers.slice(10), arriving]);
  const target = restored.placements.find((p) => p.key === key);
  assert.notEqual(target.x, origin.x);
  assert.deepEqual(restored.poses.get(key), before);

  const movingAt = 1.75;
  const moving = sample(movingAt).poses.get(key);
  const travel = (movingAt - reopenAt) / (expiresAt - reopenAt);
  assert.deepEqual(
    [moving.x, moving.y, moving.px, moving.flash],
    [
      roundEven(before.x + (target.x - before.x) * travel),
      roundEven(before.y + (target.y - before.y) * travel),
      roundEven(before.px + (target.px - before.px) * travel),
      0,
    ],
  );
  assert.equal(sample(expiresAt).poses.get(key), undefined);
});

test("a HATCH remains continuous when its placement changes size", () => {
  const time = clock();
  const step = createBoardStep({ now: time.now });
  const key = keyOf("Z", "cockpit");
  const egg = ticket({ ticketId: "Z", stage: "plan", status: "pending" });
  const running = ticket({ ticketId: "Z", stage: "plan" });
  step.advance({ requestOrdinal: 1, board: board() });
  time.set(1);
  const initial = step.advance({ requestOrdinal: 2, board: board({ sequence: 2, tickets: [egg] }) });
  const resizeAt = 1.25;
  const expiresAt = 2.2;
  time.set(resizeAt);
  const before = step.sample().poses.get(key);
  assert.equal(before.kind, "hatch");
  assert.equal(before.visible, true);
  const resized = step.advance({ requestOrdinal: 3, board: board({ sequence: 3, tickets: [running] }) });
  const [target] = resized.frame.placements;
  assert.notEqual(initial.frame.placements[0].px, target.px);
  assert.deepEqual(resized.frame.poses.get(key), before);

  time.set(1.75);
  const moving = step.sample().poses.get(key);
  const travel = (time.now() - resizeAt) / (expiresAt - resizeAt);
  assert.deepEqual(
    [moving.x, moving.y, moving.px, moving.flash],
    [
      roundEven(before.x + (target.x - before.x) * travel),
      roundEven(before.y + (target.y - before.y) * travel),
      roundEven(before.px + (target.px - before.px) * travel),
      0,
    ],
  );
  time.set(expiresAt);
  assert.equal(step.sample().poses.get(key), undefined);
});

test("an UNFOLD that begins in overflow uses the running tier when a slot opens", () => {
  const { key, fillers, poll } = overflowReplay();
  const pending = ticket({ ticketId: "Z", status: "pending" });
  const running = ticket({ ticketId: "Z" });
  poll(0, [pending, ...fillers]);
  assert.equal(poll(3, [pending, ...fillers]).backlog[0]?.key, key);
  const overflow = poll(4, [running, ...fillers]);
  assert.equal(overflow.overflow[0]?.key, key);
  const restored = poll(4.4, [...fillers.slice(1), running]);
  const placement = restored.placements.find((p) => p.key === key);
  const unfold = restored.poses.get(key);
  assert.equal(unfold.kind, "unfold");
  assert.equal(unfold.px, placement.px / 2);
  assert.deepEqual([unfold.spriteFrom, unfold.spriteTo], [placement.tier, placement.tier]);
});

test("FOLD starts at zero size when it replaces a suppressed overflow EVOLVE", () => {
  const { key, fillers, poll } = overflowReplay();
  const pending = ticket({ ticketId: "Z", status: "pending" });
  poll(0, [...fillers, ticket({ ticketId: "Z", stage: "plan" })]);
  const overflow = poll(1, [...fillers, pending]);
  assert.equal(overflow.overflow[0]?.key, key);
  assert.equal(overflow.poses.get(key)?.kind, "evolve");
  const folding = poll(4, [...fillers, pending]);
  assert.equal(folding.backlog[0]?.key, key);
  const { kind, x, y, px, visible } = folding.poses.get(key);
  assert.deepEqual({ kind, x, y, px, visible }, { kind: "fold", ...tallyAnchor(pending.stage), visible: false });
});

test("reselecting an interaction pair restarts its lifetime without duplicating the record", () => {
  const time = clock();
  const step = createBoardStep({ now: time.now });
  const poll = (sequence, stageA, stageB) =>
    step.advance({
      requestOrdinal: sequence,
      board: board({
        sequence,
        tickets: [ticket({ ticketId: "A", stage: stageA }), ticket({ ticketId: "B", stage: stageB })],
      }),
    }).frame.interactions;
  poll(1, "plan", "plan");
  time.set(1);
  const first = poll(2, "impl", "impl");
  assert.equal(first.length, 1);
  time.set(1.25);
  assert.ok(step.sample().interactions[0].progress > 0);
  const second = poll(3, "impl", "review");
  assert.equal(second.length, 1);
  assert.deepEqual(second[0].pair, first[0].pair);
  assert.notEqual(second[0].y, first[0].y);
  assert.equal(second[0].progress, 0);
  time.set(1.4);
  assert.equal(step.sample().interactions.length, 1);
  time.set(1.65);
  assert.deepEqual(step.sample().interactions, []);
});
