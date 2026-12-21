// Acceptance criteria (the bundled monospace font):
//  1. The app serves Monaspace Neon itself, and it loads: no installed copy is needed.
//  2. A terminal measures its cell from that face (0.62em wide, Monaspace's advance), not a
//     fallback's: it was loaded before the pane existed.
//  3. All text in the app (tree, tabs, menus, dialogs, form controls) uses the same face through --font-mono,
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
    const rows = document.querySelector(".tabview.active .xterm-rows");
    const probe = rows?.querySelector("div span:not(.xterm-cursor)");
    const text = probe?.textContent ?? "";
    const size = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--font-term"));
    const cell = probe ? probe.getBoundingClientRect().width / text.length : 0;
    return { family: rows ? getComputedStyle(rows).fontFamily : "", size, cell };
  });
  assert.match(m.family, /Monaspace Neon/);
  assert.ok(
    Math.abs(m.cell - m.size * NEON_ADVANCE_EM) < 0.1,
    `cell ${m.cell}px, expected ${m.size * NEON_ADVANCE_EM}px (${m.size}px x ${NEON_ADVANCE_EM})`,
  );
  await c.shot("terminal-font");
});

test("one face everywhere: every element with text, form controls included, uses --font-mono", async () => {
  // Open the launcher editor too, so its headings, inputs and hints are on the page.
  await c.page.locator("#treeconfig").click();
  try {
    await c.page.locator("dialog[open] input").first().waitFor();
    const seen = new Set(await scanFaces("config-editor-font"));
    // The General item holds the editor's <select>s (the default launcher, the theme).
    await c.page.locator("dialog[open]").getByText("General", { exact: true }).click();
    await c.page.locator("dialog[open] select").first().waitFor();
    for (const tag of await scanFaces("config-editor-general-font")) seen.add(tag);
    // An empty program shows the "Will run:" hint in a <code> without .mono (the UA's monospace).
    const dialog = c.page.locator("dialog[open]");
    await dialog.locator(".ce-item-name", { hasText: "Shell" }).first().click();
    await dialog.getByLabel("Program", { exact: true }).fill("");
    await dialog.locator("code.ce-willrun-empty").waitFor();
    for (const tag of await scanFaces("config-editor-empty-program-font")) seen.add(tag);
    // The unsaved edit makes Escape ask to discard: that dialog's title and buttons are scanned too.
    await c.page.keyboard.press("Escape");
    const ask = c.page.getByRole("dialog", { name: "Discard changes?" });
    await ask.waitFor();
    for (const tag of await scanFaces("config-editor-discard-font")) seen.add(tag);
    await ask.getByRole("button", { name: "Discard" }).click();
    // The scan must have reached the controls the inherit rule exists for, not passed on an empty page.
    for (const tag of ["input", "select", "button", "h3", "span", "code"])
      assert.ok(seen.has(tag), `scanned a <${tag}>`);
  } finally {
    await c.page.evaluate(() => {
      for (const d of document.querySelectorAll("dialog[open]")) if (d instanceof HTMLDialogElement) d.close();
    });
  }
});

/**
 * Asserts every visible element with its own text, and every form control, is in the page's face.
 * @param {string} shot  screenshot name
 * @returns {Promise<string[]>} the tag names it inspected
 */
async function scanFaces(shot) {
  const found = await c.page.evaluate(() => {
    const mono = getComputedStyle(document.body).fontFamily;
    const bad = [];
    const seen = new Set();
    for (const node of document.querySelectorAll("body *")) {
      if (!(node instanceof HTMLElement) || node.closest(".xterm, svg") || !node.checkVisibility()) continue;
      const hasText = [...node.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
      if (!hasText && !node.matches("input, select, textarea, button")) continue;
      const family = getComputedStyle(node).fontFamily;
      seen.add(node.tagName.toLowerCase());
      if (family !== mono) bad.push(`${node.tagName.toLowerCase()}.${node.className}: ${family}`);
    }
    return { mono, bad, seen: [...seen] };
  });
  assert.match(found.mono, /^"?Monaspace Neon"?,/, "the page itself is set in the bundled face");
  assert.deepEqual(found.bad, [], "elements drawn in a face other than --font-mono");
  await c.shot(shot);
  return found.seen;
}
