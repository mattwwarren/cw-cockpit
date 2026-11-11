// Acceptance criterion 2 for the bundled font (see font.e2e.mjs): the face is loaded before the
// first pane can exist, even when the font is slow to arrive. The tree is wired after the font
// wait in app.js, so a tree row on screen means panes may now be created: the face must already be
// loaded by then, or xterm would measure its cell from the fallback.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sleep } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

let c;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"] });
});
after(async () => {
  await c?.close();
});

test("a slow font holds back the first pane instead of being measured against the fallback", async () => {
  await c.page.route("**/*.woff2", async (route) => {
    await sleep(1200);
    await route.continue();
  });
  // Not the default wait: the load event itself waits for fonts, which would hide the ordering.
  await c.page.reload({ waitUntil: "commit" });
  await c.page.locator("#treelist .nname", { hasText: "alpha" }).waitFor();
  const status = await c.page.evaluate(
    () => [...document.fonts].find((f) => f.family.replaceAll('"', "") === "Monaspace Neon")?.status,
  );
  assert.equal(status, "loaded", "the tree was usable while the font was still on its way");
});
