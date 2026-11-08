import assert from "node:assert/strict";
import { test } from "node:test";
import { lampLabel } from "../public/lib/sessions.js";

test("lampLabel puts a client lamp into words", () => {
  assert.equal(lampLabel("fine"), "fine");
  assert.equal(lampLabel("needs_you"), "needs you");
  assert.equal(lampLabel("blocked"), "blocked");
  assert.equal(lampLabel("blocked", true), "lane cap reached");
  assert.equal(lampLabel("something-new"), "fine");
});
