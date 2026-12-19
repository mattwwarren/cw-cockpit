// Acceptance criterion for the bundled font (see font.e2e.mjs): on a slow link the face can arrive
// after boot stopped waiting for it (3 s). A terminal opened in between measured its cell against
// the fallback; when the face lands it must measure again, so the grid matches what is drawn.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openShell, sleep, until, waitForPrompt } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

const NEON_ADVANCE_EM = 1240 / 2000;
const SLOW_MS = 4500; // longer than boot's wait for the face

let c;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"] });
});
after(async () => {
  await c?.close();
});

/** The terminal's cell width and the cell width Monaspace would give at the terminal size. */
const cell = () =>
  c.page.evaluate((advance) => {
    const rows = document.querySelector(".tabview.active .xterm-rows");
    const probe = rows?.querySelector("div span:not(.xterm-cursor)");
    if (!probe) return null;
    const text = probe.textContent ?? "";
    const size = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--font-term"));
    return {
      cell: probe.getBoundingClientRect().width / text.length,
      neon: size * advance,
      family: rows ? getComputedStyle(rows).fontFamily : "",
    };
  }, NEON_ADVANCE_EM);

test("a face that arrives late is measured again by a terminal opened before it", async () => {
  await c.page.route("**/*.woff2", async (route) => {
    await sleep(SLOW_MS);
    await route.continue();
  });
  await c.page.reload({ waitUntil: "commit" });
  await c.page.locator("#treelist .nname", { hasText: "alpha" }).waitFor({ timeout: 15_000 }); // after the 3 s wait
  await openShell(c, "alpha");
  await waitForPrompt(c);
  const early = await until("the terminal to be measured", cell);
  const e = /** @type {{cell: number, neon: number}} */ (early);
  assert.ok(Math.abs(e.cell - e.neon) > 0.1, "measured against Monaspace before it had arrived");
  await until(
    "the terminal to measure again with the face",
    async () => {
      const m = await cell();
      return m && Math.abs(m.cell - m.neon) < 0.1;
    },
    15_000,
  );
  await c.shot("terminal-font-late");
});
