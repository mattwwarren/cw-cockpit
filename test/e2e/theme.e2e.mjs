// The theme setting (config.json `appearance.theme`: "system" | "light" | "dark", UX-CONVENTIONS.md "Theme").
//
// Acceptance criteria:
//  - "dark" makes the whole app dark even when the system prefers light, and "light" makes it light
//    even when the system prefers dark: the interface, a terminal, the Squad board and a file preview.
//  - "system" (the default) follows the system's preference, as before.
//  - The theme is a Theme select in the launcher editor's General item; saving it re-themes the
//    interface, open terminals, the board and previews at once, with no reload, and "System" removes
//    the key from the file.
//  - In the desktop app the choice also reaches the window itself (nativeTheme), so the page's own
//    prefers-color-scheme agrees with it.
//  - Where Electron cannot see a dark desktop (Linux without a portal) but the desktop settings say
//    dark, "system" is dark.
//  - Both explicit themes pass the axe scan, with the editor's Theme field open.
//  - In both themes the layer behind the terminal's padding is the terminal background.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { openPreviewPage, previewFrame, untilFrameShows, writeWorkspaceFile } from "./preview-kit.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

// tokens.css: the page, the terminal and the preview's own colours in each scheme.
const LIGHT = { page: "rgb(241, 241, 239)", term: "rgb(255, 255, 255)" };
const DARK = { page: "rgb(15, 15, 17)", term: "rgb(10, 10, 12)" };

/** What is drawn now: the body, the terminal's surface, the theme attribute, and the media query. */
const seen = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() => ({
    page: getComputedStyle(document.body).backgroundColor,
    term: (() => {
      const surface = document.querySelector(".tabview.active .xterm");
      return surface ? getComputedStyle(surface).backgroundColor : "";
    })(),
    viewport: (() => {
      const layer = document.querySelector(".tabview.active .xterm-viewport");
      return layer ? getComputedStyle(layer).backgroundColor : "";
    })(),
    attr: document.documentElement.dataset.theme ?? null,
    scheme: getComputedStyle(document.documentElement).colorScheme,
    mediaDark: matchMedia("(prefers-color-scheme: dark)").matches,
  }));

const nativeSource = (/** @type {Cockpit} */ c) => c.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);

/** The Squad board's corner pixel (the field colour) as an rgb string, once the board has painted. */
const boardField = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() => {
    const canvas = document.querySelector(".squad-board canvas");
    if (!(canvas instanceof HTMLCanvasElement)) return "";
    const [r, g, b, a] = canvas.getContext("2d")?.getImageData(2, 2, 1, 1).data ?? [];
    return a ? `rgb(${r}, ${g}, ${b})` : "";
  });

/** The preview document's own view: whether it is dark, and its colour scheme. */
const previewSeen = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() => {
    const frame = /** @type {HTMLIFrameElement | null} */ (document.querySelector(".tabview.active .preview-frame"));
    const doc = frame?.contentDocument;
    return {
      attr: doc?.documentElement.dataset.theme ?? null,
      scheme: doc ? getComputedStyle(doc.documentElement).colorScheme : "",
      text: doc ? getComputedStyle(doc.body).color : "",
    };
  });

/** Opens the launcher editor on General; returns the Theme select and Save. */
async function general(/** @type {Cockpit} */ c) {
  await c.page.locator("#treeconfig").click();
  const dialog = c.page.getByRole("dialog", { name: "Launchers" });
  await dialog.locator(".ce-item-name", { hasText: "General" }).first().click();
  return {
    dialog,
    theme: dialog.getByLabel("Theme", { exact: true }),
    save: dialog.getByRole("button", { name: "Save", exact: true }),
    close: dialog.getByRole("button", { name: "Close", exact: true }),
  };
}

/** Opens the Squad board in a new tab (the cw feed is stubbed to fail, so it is empty but painted). */
async function openBoard(/** @type {Cockpit} */ c) {
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  await c.page.locator(".squad-board canvas").waitFor();
}

test("dark overrides a light system, light overrides a dark system, and system follows it", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"], appearance: { theme: "dark" } });
  try {
    await openShell(c, "alpha");
    const file = writeWorkspaceFile(c, "alpha/notes.md", "# Release notes\n\nPlain **bold** text.\n");
    await openPreviewPage(c, file);
    await untilFrameShows(c, "Release notes");
    await c.page.emulateMedia({ colorScheme: "light" }); // the system says light
    await until("dark throughout", async () => {
      const s = await seen(c);
      return s.page === DARK.page && s.attr === "dark" && s.scheme === "dark";
    });
    assert.equal(await nativeSource(c), "dark", "the window itself is told");
    assert.equal((await previewSeen(c)).scheme, "dark", "the preview document follows");
    assert.equal((await previewSeen(c)).text, "rgb(255, 255, 255)", "its text is light on dark");
    await c.shot("dark-over-light-system-preview");

    await c.page.keyboard.press("Control+1");
    await until("the terminal is dark", async () => (await seen(c)).term === DARK.term);
    assert.equal((await seen(c)).viewport, DARK.term);
    await assertAccessible(c.page, "theme-dark-forced");
    await c.shot("dark-over-light-system-terminal");
  } finally {
    await c.close();
  }

  const light = await launchCockpit({ workspaceDirs: ["alpha"], appearance: { theme: "light" } });
  try {
    await openShell(light, "alpha");
    await light.page.emulateMedia({ colorScheme: "dark" }); // the system says dark
    await until("light throughout", async () => {
      const s = await seen(light);
      return s.page === LIGHT.page && s.term === LIGHT.term && s.attr === "light" && s.scheme === "light";
    });
    assert.equal((await seen(light)).viewport, LIGHT.term);
    assert.equal(await nativeSource(light), "light");
    await assertAccessible(light.page, "theme-light-forced");
    await light.shot("light-over-dark-system");
  } finally {
    await light.close();
  }

  const system = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(system, "alpha");
    for (const [scheme, want] of /** @type {const} */ ([
      ["dark", DARK],
      ["light", LIGHT],
    ])) {
      await system.page.emulateMedia({ colorScheme: scheme });
      await until(`system ${scheme}`, async () => {
        const s = await seen(system);
        return s.page === want.page && s.term === want.term && s.attr === null;
      });
      assert.equal((await seen(system)).viewport, want.term);
    }
    assert.equal(await nativeSource(system), "system");
  } finally {
    await system.close();
  }
});

test("choosing a theme in the editor re-themes the page, the terminal, the board and the preview at once", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await c.page.emulateMedia({ colorScheme: "light" });
    await openShell(c, "alpha");
    assert.equal((await seen(c)).viewport, LIGHT.term);
    const file = writeWorkspaceFile(c, "alpha/notes.md", "# Release notes\n");
    await openPreviewPage(c, file);
    await untilFrameShows(c, "Release notes");
    await c.page.keyboard.press("Control+1");
    await openBoard(c);
    await until("the board painted light", async () => (await boardField(c)) === LIGHT.page);

    const editor = await general(c);
    assert.equal(await editor.theme.inputValue(), "system");
    assert.deepEqual(await editor.theme.locator("option").allTextContents(), ["System", "Light", "Dark"]);
    await editor.theme.selectOption("dark");
    await until("Save to enable", () => editor.save.isEnabled());
    await editor.theme.scrollIntoViewIfNeeded();
    await assertAccessible(c.page, "theme-field", { within: "dialog[open]" });
    await c.shot("theme-field");
    await editor.save.click();
    await until("theme in the file", () => JSON.parse(readFileSync(c.configPath, "utf8")).appearance?.theme === "dark");
    await until("the page dark with no reload", async () => (await seen(c)).page === DARK.page);
    await editor.close.click();
    // The board sat in a background tab: it repainted from the theme change and shows dark when shown.
    await c.page.locator("#tabs .tab", { hasText: "Squad" }).first().click();
    await until("the board repainted dark", async () => (await boardField(c)) === DARK.page);
    await c.shot("board-dark");

    await c.page.locator("#tabs .tab", { hasText: "alpha" }).first().click();
    await until("the terminal re-themed", async () => (await seen(c)).term === DARK.term);
    assert.equal((await seen(c)).viewport, DARK.term);
    await c.page.locator("#tabs .tab").filter({ hasText: "notes.md" }).first().click();
    await until("the preview is dark", async () => (await previewSeen(c)).scheme === "dark");
    assert.equal(await previewFrame(c).locator("h1").textContent(), "Release notes");
    await c.shot("preview-dark");

    // System removes the key, and the page follows the (light) system again.
    const again = await general(c);
    assert.equal(await again.theme.inputValue(), "dark");
    await again.theme.selectOption("system");
    await until("Save to enable", () => again.save.isEnabled());
    await again.save.click();
    await until("the key leaves the file", () => !("appearance" in JSON.parse(readFileSync(c.configPath, "utf8"))));
    await until("the page light again", async () => (await seen(c)).page === LIGHT.page);
    assert.equal((await seen(c)).attr, null);
    assert.equal(await nativeSource(c), "system");
  } finally {
    await c.close();
  }
});

test("system is dark where Electron cannot see a dark desktop but the desktop settings say so", async () => {
  const stub = `#!/bin/sh\ncase "$*" in\n  *color-scheme*) echo "'prefer-dark'" ;;\n  *) echo "'Adwaita'" ;;\nesac\n`;
  const c = await launchCockpit({ workspaceDirs: ["alpha"], stubs: { gsettings: stub } });
  try {
    // Playwright pins prefers-color-scheme to light unless told otherwise: let the window's own through.
    await c.page.emulateMedia({ colorScheme: null });
    await until("native theme dark from the settings", async () => (await nativeSource(c)) === "dark");
    await until("the page dark with no emulation", async () => {
      const s = await seen(c);
      return s.mediaDark && s.page === DARK.page && s.attr === null;
    });
    await c.shot("system-dark-from-settings");
  } finally {
    await c.close();
  }
});
