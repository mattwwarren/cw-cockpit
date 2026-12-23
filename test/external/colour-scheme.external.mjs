// External tier: this pins Playwright and Chromium colour-scheme emulation reaching matchMedia, with no
// line of ours involved. It matters because public/styles/tokens.css and public/features/board-scene.js
// rely on the `prefers-color-scheme` query.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { launchCockpit } from "../e2e/harness.mjs";

/** @type {import("../e2e/flows.mjs").Cockpit} */
let c;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"] });
});
after(async () => {
  await c?.close();
});

for (const scheme of /** @type {const} */ (["light", "dark"])) {
  test(`${scheme}: the colour scheme under test is really applied`, async () => {
    await c.page.emulateMedia({ colorScheme: scheme });
    const dark = await c.page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
    assert.equal(dark, scheme === "dark");
  });
}
