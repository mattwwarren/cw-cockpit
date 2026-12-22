// External tier: this asserts only what the electron package ships, not a line of ours. It matters because
// README "Install", preflight.mjs's missing-binary message and electron-repair.mjs rely on it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

test("the electron package has no install script, so a fresh install has no binary", () => {
  // README "Install" relies on this; if Electron brings a script back, revisit that text
  const manifest = createRequire(import.meta.url).resolve("electron/package.json");
  assert.equal(JSON.parse(readFileSync(manifest, "utf8")).scripts, undefined);
});
