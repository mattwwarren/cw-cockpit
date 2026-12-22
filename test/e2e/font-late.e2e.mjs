// Acceptance criterion for the bundled font (see font.e2e.mjs): on a slow link the face can arrive
// after boot stopped waiting for it (3 s). A terminal opened in between measured its cell against
// the fallback; when the face lands it must measure again, so the grid matches what is drawn.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openShell, until, waitForPrompt } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { cellCentre } from "./terminal-cells-kit.mjs";

const NEON_ADVANCE_EM = 1240 / 2000;

let c;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"] });
});
after(async () => {
  await c?.close();
});

/**
 * xterm's grid cell width, the width Monaspace would give at the terminal size, and how far the grid
 * sticks out of its pane. The grid is measured, not the drawn glyphs: spans already on screen reflow
 * to a new face by themselves, whether or not xterm measured again.
 */
async function grid() {
  const first = await cellCentre(c, 0, 0);
  const second = await cellCentre(c, 1, 0);
  const { size, overflow } = await c.page.evaluate(() => {
    const pane = ".tabview.active .pane.focused";
    const right = (selector) => document.querySelector(`${pane} ${selector}`).getBoundingClientRect().right;
    return {
      size: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--font-term")),
      overflow: right(".xterm-screen") - right(".phost"),
    };
  });
  return { cell: second.x - first.x, neon: size * NEON_ADVANCE_EM, overflow };
}

test("a face that arrives late is measured again by a terminal opened before it", async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await c.page.route("**/*.woff2", async (route) => {
    await held;
    await route.continue();
  });
  try {
    await c.page.reload({ waitUntil: "commit" });
    await c.page.locator("#treelist .nname", { hasText: "alpha" }).waitFor({ timeout: 15_000 }); // after the 3 s wait
    await openShell(c, "alpha");
    await waitForPrompt(c);
    const early = await grid();
    assert.ok(Math.abs(early.cell - early.neon) > 0.1, "measured against Monaspace before it had arrived");
    release();
    await until(
      "the terminal to measure again with the face",
      async () => {
        const m = await grid(); // polled: tmux's pane_width lags the refit for a moment
        return Math.abs(m.cell - m.neon) < 0.1 && m.overflow <= 0.5;
      },
      15_000,
    );
    await c.shot("terminal-font-late");
  } finally {
    release();
  }
});
