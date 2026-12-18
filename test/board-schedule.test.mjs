import assert from "node:assert/strict";
import { test } from "node:test";
import { scheduleFixture } from "./board-scheduler-fixtures.mjs";

test("one capped chain cancels hidden work and discards stale deliveries", async () => {
  const { createBoardSchedule } = await import("../public/features/board-schedule.js");
  const time = scheduleFixture();
  const paints = [];
  const schedule = createBoardSchedule({
    ...time,
    draw: (at) => {
      paints.push(at);
      return at;
    },
  });
  schedule.setVisible(true);
  schedule.invalidate();
  for (let i = 0; i < 1000; i++) {
    time.advance(0.001);
    time.deliver();
  }
  assert.ok(paints.length >= 25 && paints.length <= 30);
  schedule.setVisible(false);
  const delivered = time.counts.delivered;
  time.advance(4);
  time.deliver();
  time.deliverStale();
  assert.equal(time.counts.delivered, delivered);
  assert.equal(paints.length, delivered);
  schedule.setVisible(true);
  assert.equal(time.queued.size, 1);
  schedule.dispose();
  assert.equal(time.queued.size, 0);
});

test("a finite visual deadline wakes once and a release invalidates an idle hold", async () => {
  const { createBoardSchedule } = await import("../public/features/board-schedule.js");
  const time = scheduleFixture();
  let next = 5;
  let paints = 0;
  const schedule = createBoardSchedule({
    ...time,
    draw() {
      paints++;
      return next;
    },
  });
  schedule.setVisible(true);
  time.deliver();
  assert.equal(time.queued.size, 1);
  time.advance(4);
  time.deliver();
  assert.equal(paints, 1);
  next = Infinity;
  time.advance(1);
  time.deliver();
  assert.equal(time.queued.size, 0);
  next = time.now();
  schedule.invalidate();
  time.advance(0.04);
  time.deliver();
  assert.equal(time.queued.size, 1);
});

test("controller can wake a static scene and hidden callbacks cannot renew", async () => {
  const { createBoardSchedule } = await import("../public/features/board-schedule.js");
  const time = scheduleFixture();
  const services = [];
  const schedule = createBoardSchedule({
    ...time,
    prepare(at) {
      services.push(at);
      return at + 15;
    },
    draw: () => Infinity,
  });
  schedule.setVisible(true);
  time.deliver();
  assert.equal(time.queued.size, 1);
  time.set(15);
  time.deliver();
  assert.deepEqual(services, [0, 15]);
  schedule.setVisible(false);
  time.set(30);
  time.deliverStale();
  assert.deepEqual(services, [0, 15]);
});
