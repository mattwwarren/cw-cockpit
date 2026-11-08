import assert from "node:assert/strict";
import { test } from "node:test";
import { navigateKey } from "../public/lib/list-keys.js";

test("vertical arrows wrap round the ends when asked to", () => {
  assert.equal(navigateKey(3, 0, "ArrowDown", { wrap: true }), 1);
  assert.equal(navigateKey(3, 2, "ArrowDown", { wrap: true }), 0);
  assert.equal(navigateKey(3, 0, "ArrowUp", { wrap: true }), 2);
  assert.equal(navigateKey(3, 1, "ArrowUp", { wrap: true }), 0);
});

test("vertical arrows stop at the ends when not wrapping", () => {
  assert.equal(navigateKey(3, 2, "ArrowDown", { wrap: false }), 2);
  assert.equal(navigateKey(3, 0, "ArrowUp", { wrap: false }), 0);
  assert.equal(navigateKey(3, 0, "ArrowDown", { wrap: false }), 1);
  assert.equal(navigateKey(3, -1, "ArrowDown", { wrap: false }), 0, "nothing current: the first item");
  assert.equal(navigateKey(3, -1, "ArrowUp", { wrap: false }), 0);
});

test("horizontal lists use Left and Right and ignore Up and Down", () => {
  assert.equal(navigateKey(3, 2, "ArrowRight", { wrap: true, horizontal: true }), 0);
  assert.equal(navigateKey(3, 0, "ArrowLeft", { wrap: true, horizontal: true }), 2);
  assert.equal(navigateKey(3, 1, "ArrowDown", { wrap: true, horizontal: true }), null);
  assert.equal(navigateKey(3, 1, "ArrowRight", { wrap: true }), null);
});

test("Home and End jump to the ends; other keys and empty lists lead nowhere", () => {
  assert.equal(navigateKey(4, 2, "Home", { wrap: false }), 0);
  assert.equal(navigateKey(4, 1, "End", { wrap: true }), 3);
  assert.equal(navigateKey(4, 1, "PageDown", { wrap: true }), null);
  assert.equal(navigateKey(4, 1, "a", { wrap: true }), null);
  assert.equal(navigateKey(0, -1, "ArrowDown", { wrap: true }), null);
  assert.equal(navigateKey(0, -1, "Home", { wrap: true }), null);
});
