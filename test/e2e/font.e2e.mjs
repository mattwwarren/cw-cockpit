// Acceptance criteria (the bundled monospace font):
//  1. The app serves Monaspace Neon itself, and it loads: no installed copy is needed.
//  2. A terminal measures its cell from that face (0.62em wide, Monaspace's advance), not a
//     fallback's: it was loaded before the pane existed.
//  3. The tree, the tab labels and the other monospace text use the same face through --font-mono,
//     and bold keeps working (the file is a variable font whose default weight is 200).
//  4. A face that cannot load changes nothing else: the app boots, a terminal opens and its cell
//     is the fallback's. (font-fallback.e2e.mjs)
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openShell, waitForPrompt } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

const NEON_ADVANCE_EM = 1240 / 2000; // read from the font file's hmtx: every glyph is this wide

let c;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"] });
});
after(async () => {
  await c?.close();
});

test("the bundled face is served by the app and loaded before anything is drawn", async () => {
  const state = await c.page.evaluate(async () => {
    const face = [...document.fonts].find((f) => f.family.replaceAll('"', "") === "Monaspace Neon");
    return { status: face?.status, ranges: face && [face.weight, face.stretch, face.style] };
  });
  assert.equal(state.status, "loaded");
  assert.deepEqual(state.ranges, ["200 800", "100% 125%", "oblique 0deg 11deg"]);
  assert.equal(await c.page.evaluate(() => document.fonts.check('15px "Monaspace Neon"')), true);
});

test("--font-mono puts the bundled face first and keeps the old stack as the fallback", async () => {
  const token = await c.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--font-mono"));
  assert.match(token, /^\s*"Monaspace Neon", ui-monospace, "DejaVu Sans Mono", monospace\s*$/);
});

test("the tree and tab text use the face, at the weight the stylesheet asks for", async () => {
  await c.page.locator("#treelist .nname", { hasText: "alpha" }).waitFor();
  const style = await c.page.evaluate(() => {
    const s = getComputedStyle(/** @type {Element} */ (document.querySelector("#treelist .nname")));
    return { family: s.fontFamily, weight: s.fontWeight };
  });
  assert.match(style.family, /^"?Monaspace Neon"?,/);
  assert.equal(style.weight, "600");
  await c.shot("tree-font");
});

test("a terminal's cell is Monaspace's: 0.62em wide at the terminal size, and drawn in the face", async () => {
  await openShell(c, "alpha");
  await waitForPrompt(c);
  const m = await c.page.evaluate(() => {
    const probe = /** @type {HTMLElement} */ (document.querySelector(".tabview.active .xterm-char-measure-element"));
    const size = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--font-term"));
    const cell = probe.getBoundingClientRect().width / (probe.textContent?.length || 1);
    return { family: getComputedStyle(probe).fontFamily, size, cell };
  });
  assert.match(m.family, /Monaspace Neon/);
  assert.ok(
    Math.abs(m.cell - m.size * NEON_ADVANCE_EM) < 0.1,
    `cell ${m.cell}px, expected ${m.size * NEON_ADVANCE_EM}px (${m.size}px x ${NEON_ADVANCE_EM})`,
  );
  await c.shot("terminal-font");
});
