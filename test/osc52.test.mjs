import assert from "node:assert/strict";
import { test } from "node:test";
import { clipboardWrite } from "../public/lib/osc52.js";

const b64 = (/** @type {string} */ text) => Buffer.from(text, "utf8").toString("base64");

test("a write returns its text, with or without named selections", () => {
  assert.equal(clipboardWrite(`c;${b64("hello")}`), "hello");
  assert.equal(clipboardWrite(`;${b64("hello")}`), "hello");
  assert.equal(clipboardWrite(`cp01;${b64("two words")}`), "two words");
});

test("the text is decoded as UTF-8", () => {
  assert.equal(clipboardWrite(`c;${b64("naïve ✓ 日本")}`), "naïve ✓ 日本");
  assert.equal(clipboardWrite(`c;${b64("line one\nline two\n")}`), "line one\nline two\n");
});

test("a read request is never answered", () => {
  assert.equal(clipboardWrite("c;?"), null);
  assert.equal(clipboardWrite(";?"), null);
});

test("a clear or a malformed payload changes nothing", () => {
  for (const data of [
    "c;", // clear
    "", // no separator
    `x;${b64("hi")}`, // unknown selection
    "c;not base64!",
    "c;a", // a base64 length of 4n+1 cannot be decoded
    `c;${Buffer.from([0xff, 0xfe]).toString("base64")}`, // not UTF-8
  ]) {
    assert.equal(clipboardWrite(data), null, `accepted ${JSON.stringify(data)}`);
  }
});

test("unpadded base64 is accepted", () => {
  assert.equal(clipboardWrite("c;aGVsbG8"), "hello");
});
