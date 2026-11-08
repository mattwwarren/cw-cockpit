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

test("refuses input past the limit without cutting a chunk, and keeps what fits", () => {
  const buffer = createInputBuffer(10);
  assert.equal(buffer.push("12345678"), true);
  assert.equal(buffer.push("abc"), false);
  assert.equal(buffer.push("xy"), true);
  assert.deepEqual(buffer.drain(), ["12345678", "xy"]);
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
