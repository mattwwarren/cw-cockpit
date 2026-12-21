// Acceptance criterion 4 for the bundled font (see font.e2e.mjs): when the face cannot load, the
// app still boots, a terminal still opens, and everything falls back to the system stack.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openShell, until, waitForPrompt } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

const NEON_ADVANCE_EM = 1240 / 2000;

let c;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"] });
  // Refuse the font from now on, then start the page over: the next load cannot get it.
  await c.page.route("**/*.woff2", (route) => route.abort());
  await c.page.reload();
});
after(async () => {
  await c?.close();
});

test("the app boots without the face, and the face is not loaded", async () => {
  await c.page.locator("#treelist .nname", { hasText: "alpha" }).waitFor();
  const loaded = await c.page.evaluate(() => document.fonts.check('15px "Monaspace Neon"'));
  assert.equal(loaded, false);
});

test("a terminal opens on the fallback face, and its grid is that font's, not Monaspace's", async () => {
  await openShell(c, "alpha");
  await waitForPrompt(c);
  const m = await until("the terminal to be measured", () =>
    c.page.evaluate(() => {
      const rows = document.querySelector(".tabview.active .xterm-rows");
      const probe = rows?.querySelector("div span:not(.xterm-cursor)");
      if (!probe) return null;
      const text = probe.textContent ?? "";
      const size = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--font-term"));
      return { size, cell: probe.getBoundingClientRect().width / text.length };
    }),
  );
  const neon = /** @type {{size: number, cell: number}} */ (m).size * NEON_ADVANCE_EM;
  assert.ok(Math.abs(/** @type {{cell: number}} */ (m).cell - neon) > 0.1, "the cell is still Monaspace's width");
  await c.shot("terminal-fallback");
});
