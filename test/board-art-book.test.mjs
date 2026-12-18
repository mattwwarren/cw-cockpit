import assert from "node:assert/strict";
import { test } from "node:test";
import { BASE_FAMILY, createArtBook } from "../public/lib/board/art-book.js";
import { keyOf } from "../public/lib/board/identity.js";
import { HOLD_WALK, WHITEOUT } from "../public/lib/board/moment-model.js";
import { createBoardStep } from "../public/lib/board/step.js";
import { board, clock, ticket } from "./board-fixtures.mjs";

const key = keyOf("63", "cockpit");
const alias = "1234567890abcdef";
function fixture() {
  const time = clock();
  const step = createBoardStep({ now: time.now });
  const book = createArtBook();
  let ordinal = 0;
  function poll(stage, { at = ordinal * 10, reduced = false, sequence = ordinal + 1, status = "running" } = {}) {
    time.set(at);
    const result = step.advance({
      requestOrdinal: ++ordinal,
      board: board({ sequence, tickets: stage ? [ticket({ stage, status })] : [] }),
    });
    book.advance(result, reduced);
    return result;
  }
  return {
    time,
    step,
    book,
    poll,
    disconnect() {
      book.advance(step.advance({ requestOrdinal: ++ordinal, transportError: "offline" }));
    },
  };
}

test("ready before evolution switches at whiteout end, survives repeated and recovery baselines", () => {
  const { book, poll, disconnect, time } = fixture();
  poll("harden");
  book.stage(key, alias);
  poll("plan", { at: 10, status: "pending" });
  const cutover = 10 + HOLD_WALK + WHITEOUT;
  assert.equal(book.read(key, cutover - 0.001), BASE_FAMILY);
  assert.equal(book.read(key, cutover), alias);
  assert.equal(book.read(key, 9), BASE_FAMILY);
  poll("plan", { sequence: 2, at: 30, status: "pending" });
  assert.equal(book.read(key, 30), alias);
  time.set(31);
  disconnect();
  poll("impl", { sequence: 6, at: 40 });
  assert.equal(book.read(key, 40), alias);
});

test("delivery during a flash waits for a later event, including a repeated destination", () => {
  const { book, poll } = fixture();
  poll("plan");
  poll("impl", { at: 10 });
  book.stage(key, alias);
  assert.equal(book.read(key, 20), BASE_FAMILY);
  poll("plan", { at: 20 });
  poll("impl", { at: 30, reduced: true });
  assert.equal(book.read(key, 30), alias);
});

test("interruption before cutover preserves candidate and departure freezes selected family", () => {
  const { book, poll, step, time } = fixture();
  poll("plan");
  book.stage(key, alias);
  poll("impl", { at: 10 });
  poll("plan", { at: 10.5 });
  assert.equal(book.read(key, 11), BASE_FAMILY);
  poll("impl", { at: 20 });
  poll(null, { at: 22 });
  assert.equal(book.read(key, 22), alias);
  time.set(24);
  book.service(step.sample());
  assert.equal(book.retained().has(alias), false);
  poll("impl", { at: 25 });
  assert.equal(book.read(key, 25), BASE_FAMILY);
});

test("arrival never binds and reduced motion uses the event time", () => {
  const { book, poll } = fixture();
  poll(null);
  poll("harden");
  book.stage(key, alias);
  assert.equal(book.read(key, 50), BASE_FAMILY);
  poll("plan", { reduced: true });
  assert.equal(book.read(key, 20), alias);
});

test("held evolution ignores late arrivals through reveal; later equal-form evolution binds", () => {
  const { book, poll } = fixture();
  poll("harden");
  poll("plan", { at: 10, status: "pending" });
  book.stage(key, alias);
  poll("plan", { at: 30, status: "pending" });
  assert.equal(book.read(key, 30), BASE_FAMILY);
  poll("plan", { at: 31 });
  assert.equal(book.read(key, 35), BASE_FAMILY);
  poll("impl", { at: 40 });
  assert.equal(book.read(key, 42), alias);
  poll("impl", { at: 50 });
  assert.equal(book.read(key, 50), alias);
});

test("fold and unfold keep selected art and a folded departure releases it without an exit pose", () => {
  const { book, poll } = fixture();
  poll("plan");
  book.stage(key, alias);
  poll("impl", { at: 1, reduced: true });
  poll("impl", { at: 4, status: "pending" });
  const folded = poll("impl", { at: 154, status: "pending" });
  assert.equal(folded.frame.poses.get(key).kind, "fold");
  assert.equal(book.read(key, 154), alias);
  const unfolded = poll("impl", { at: 156 });
  assert.equal(unfolded.frame.poses.get(key).kind, "unfold");
  assert.equal(book.read(key, 156), alias);
  poll("impl", { at: 160, status: "pending" });
  poll("impl", { at: 310, status: "pending" });
  const departed = poll(null, { at: 312 });
  assert.equal(departed.frame.poses.get(key), undefined);
  assert.equal(book.retained().has(alias), false);
  poll("impl", { at: 315 });
  assert.equal(book.read(key, 315), BASE_FAMILY);
});

test("equal collapsed destination forms use one family for images, scale, idle and picks", async () => {
  const { projectScene, sceneTarget } = await import("../public/lib/board/scene.js");
  const { book, poll, step, time } = fixture();
  poll("impl");
  book.stage(key, alias);
  poll("review", { at: 10 });
  const base = { width: 16, height: 16, close() {} };
  const incoming = { width: 32, height: 32, close() {} };
  const frameAt = (at, withImages = true) => {
    time.set(at);
    const frame = step.sample();
    return projectScene(frame, {
      motion: true,
      art: (tuple, from, to) => {
        const selected = book.read(tuple, frame.now) === alias;
        const image = selected ? incoming : base;
        return {
          multiplier: selected ? 1.25 : 0.75,
          gaits: selected ? ["grub", "grub", "grub", "grub"] : [],
          idleDigest: new Uint8Array(32),
          images: withImages ? { [from]: image, [to]: image } : {},
        };
      },
    });
  };
  const before = frameAt(11.39).bodies[0];
  const at = frameAt(11.41).bodies[0];
  assert.equal(before.fromImage, base);
  assert.equal(at.fromImage, incoming);
  assert.equal(at.toImage, incoming);
  assert.ok(at.rect.px > before.rect.px);
  const silhouette = frameAt(11.41, false).bodies[0];
  assert.equal(silhouette.fromImage, undefined);
  assert.equal(silhouette.toImage, undefined);
  assert.deepEqual(silhouette.rect, at.rect);
  const idle = frameAt(13);
  const body = idle.bodies[0];
  assert.equal(body.fromImage, incoming);
  assert.notDeepEqual(frameAt(14.25).bodies[0].rect, body.rect, "selected family gait moves the idle body");
  assert.equal(sceneTarget(idle, body.rect.x + body.rect.px / 2, body.rect.y + body.rect.px / 2).key, key);
});

test("delivery after reveal waits through a recovery baseline, then commits at a later evolution", () => {
  const { book, poll, disconnect, time } = fixture();
  poll("harden");
  poll("plan", { at: 10 });
  time.set(14);
  book.stage(key, alias);
  assert.equal(book.read(key, 14), BASE_FAMILY);
  disconnect();
  poll("impl", { sequence: 5, at: 20 });
  assert.equal(book.read(key, 20), BASE_FAMILY);
  poll("review", { sequence: 6, at: 30, reduced: true });
  assert.equal(book.read(key, 30), alias);
  poll("impl", { sequence: 7, at: 30.2 });
  assert.equal(book.read(key, 30.2), alias);
});

test("reappearance before the departure ends starts from base even with the same tuple", () => {
  const { book, poll } = fixture();
  poll("plan");
  book.stage(key, alias);
  poll("impl", { at: 1, reduced: true });
  poll(null, { at: 2 });
  assert.equal(book.read(key, 2), alias);
  poll("impl", { at: 2.25 });
  assert.equal(book.read(key, 2.25), BASE_FAMILY);
  assert.equal(book.retained().has(alias), false);
});
