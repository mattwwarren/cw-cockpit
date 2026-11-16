import assert from "node:assert/strict";
import { test } from "node:test";
import { paneKindDef, registerPaneKind } from "../public/core/pane-kinds.js";

test("a registered kind is found by its name and returns the same definition", () => {
  const def = { restore: () => null };
  registerPaneKind("pk-test-a", def);
  assert.equal(paneKindDef("pk-test-a"), def);
});

test("an unknown kind is undefined", () => {
  assert.equal(paneKindDef("pk-test-never-registered"), undefined);
});

test("registering a kind again replaces its definition", () => {
  const first = { restore: () => null };
  const second = { restore: () => null, sourceDecided: () => true };
  registerPaneKind("pk-test-b", first);
  registerPaneKind("pk-test-b", second);
  assert.equal(paneKindDef("pk-test-b"), second);
});
