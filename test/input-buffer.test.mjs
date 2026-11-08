import assert from "node:assert/strict";
import { test } from "node:test";
import { createInputBuffer, INPUT_BUFFER_LIMIT } from "../public/lib/input-buffer.js";

test("keeps input in typing order and empties on drain", () => {
  const buffer = createInputBuffer();
  assert.equal(buffer.push("ec"), true);
  assert.equal(buffer.push("ho\r"), true);
  assert.equal(buffer.size, 5);
  assert.deepEqual(buffer.drain(), ["ec", "ho\r"]);
  assert.deepEqual(buffer.drain(), []);
  assert.equal(buffer.size, 0);
});

test("refuses input past the limit without cutting a chunk, and keeps what came before", () => {
  const buffer = createInputBuffer(10);
  assert.equal(buffer.push("12345678"), true);
  assert.equal(buffer.push("abc"), false);
  assert.deepEqual(buffer.drain(), ["12345678"]);
});

test("once input was refused, every later push is refused until drain, and nothing gapped is kept", () => {
  const buffer = createInputBuffer(10);
  assert.equal(buffer.push("1234"), true);
  assert.equal(buffer.push("x".repeat(20)), false);
  assert.equal(buffer.overflowed, true);
  assert.equal(buffer.push("ok"), false, "a small chunk after the hole would be a gapped stream");
  assert.equal(buffer.size, 4);
  assert.deepEqual(buffer.drain(), ["1234"]);
  assert.equal(buffer.overflowed, false);
  assert.equal(buffer.push("fresh"), true);
});

test("clear lifts the overflow latch", () => {
  const buffer = createInputBuffer(4);
  buffer.push("toolong");
  buffer.clear();
  assert.equal(buffer.overflowed, false);
  assert.equal(buffer.push("ok"), true);
});

test("clear forgets everything", () => {
  const buffer = createInputBuffer();
  buffer.push("secret");
  buffer.clear();
  assert.deepEqual(buffer.drain(), []);
  assert.equal(buffer.size, 0);
});

test("the default limit is 64 KB", () => {
  assert.equal(INPUT_BUFFER_LIMIT, 65536);
  const buffer = createInputBuffer();
  assert.equal(buffer.push("x".repeat(INPUT_BUFFER_LIMIT)), true);
  assert.equal(buffer.push("y"), false);
});
