// The accessibility sweep, shared by the light and dark suites (a11y.e2e.mjs, a11y-dark.e2e.mjs).
//
// Acceptance criteria (UX-CONVENTIONS.md "General"), in both colour schemes:
//  - A full-document axe scan is clean on: the settled main window, a nested workspace tree, a tab
//    strip with tabs in several workspace groups (one folded), the Servers drawer with a server
//    view, an open menu, and the config editor. The allowlist is empty, so any finding fails.
//  - Tabs are exposed as tabs inside a tablist (the close buttons are not tablist content).
//  - Hovering the controls that fill with the accent or error colour keeps text legible.
//  - A keyboard-only pass: every Tab stop the main window offers shows a focus ring and is at least
//    24x24 CSS px.
// Screenshots (test-results/<suite>/): every state above, to be read by a person.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { axNodesWithRole } from "./ax-tree.mjs";
import { assertAccessible } from "./axe.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const SERVERS = [{ id: "srv", label: "Test server", path: "ws-b", command: ["sh"] }];
const TAB_STOP_LIMIT = 120;
const MIN_TARGET = 24;

/** WCAG contrast ratio of two computed `rgb(...)` / `rgba(...)` colours. */
function contrast(/** @type {string} */ a, /** @type {string} */ b) {
  const lum = (/** @type {string} */ css) => {
    const [r, g, bl] = (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
      const c = Number(v) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (bl ?? 0);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

/**
 * Hovers `locator`, then returns the contrast between its text colour and the background it paints.
 * @param {import("playwright-core").Locator} locator
 */
async function hoverContrast(locator) {
  await locator.hover();
  const [fg, bg] = await locator.evaluate((node) => {
    const style = getComputedStyle(node);
    return [style.color, style.backgroundColor];
  });
  return contrast(/** @type {string} */ (fg), /** @type {string} */ (bg));
}

/**
 * Tabs are tabs: in the browser's own accessibility tree every tablist holds only tabs (the close
 * buttons are not tablist content) and some tablist holds at least `most` of them.
 * @param {import("playwright-core").Page} page
 * @param {number} most
 */
async function assertTablistsHoldOnlyTabs(page, most) {
  const lists = await axNodesWithRole(page, "tablist");
  assert.ok(
    lists.some((list) => list.children.length >= most),
    `no tablist with ${most} tabs: ${JSON.stringify(lists)}`,
  );
  for (const list of lists) {
    const stray = list.children.filter((child) => child.role !== "tab");
    assert.deepEqual(stray, [], `tablist "${list.name}" holds non-tab children`);
  }
}

/**
 * Every tree row exposes its nesting level (aria-level on the item), directories with children say
 * whether they are expanded (aria-expanded on the row button), and the browser's accessible name for
 * the row button contains the row's visible name.
 * @param {import("playwright-core").Page} page
 */
async function assertTreeRows(page) {
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll("#treelist > li.noderow")].map((row) => ({
      name: row.querySelector(".nname")?.textContent ?? "",
      level: row.getAttribute("aria-level"),
      expanded: row.querySelector(".node")?.getAttribute("aria-expanded") ?? null,
    })),
  );
  assert.deepEqual(rows, [
    { name: "workspace", level: "1", expanded: "true" },
    { name: "ws-a", level: "2", expanded: "true" },
    { name: "sub", level: "3", expanded: "true" },
    { name: "deep", level: "4", expanded: null },
    { name: "ws-b", level: "2", expanded: null },
    { name: "ws-c", level: "2", expanded: null },
  ]);
  const items = await axNodesWithRole(page, "listitem");
  const names = items.map((item) => item.children[0]?.name ?? "");
  assert.equal(names.length, rows.length, `listitems: ${JSON.stringify(names)}`);
  for (const [i, row] of rows.entries()) {
    assert.ok(names[i]?.includes(row.name), `row "${row.name}" is named "${names[i]}"`);
  }
}

/** @param {"light" | "dark"} scheme */
export function defineA11ySuite(scheme) {
  /** @type {Cockpit} */
  let c;
  before(async () => {
    c = await launchCockpit({ workspaceDirs: ["ws-a/sub/deep", "ws-b", "ws-c"], servers: SERVERS });
    await c.page.emulateMedia({ colorScheme: scheme });
    // The sweep must scan the scheme it names; a dead emulation would scan light twice.
    const dark = await c.page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
    assert.equal(dark, scheme === "dark", `the ${scheme} colour scheme is not applied`);
    // Scan a settled rail: the cw feed (stubbed to fail) has reported, so the status is final.
    await c.page.waitForFunction(() => document.getElementById("cwstatus")?.title.includes("hermetic e2e harness"));
  });
  after(async () => {
    await c?.close();
  });

  test(`${scheme}: main window and an expanded nested tree have no violations`, async () => {
    await c.shot("main");
    await assertAccessible(c.page, "main");
    for (const name of ["ws-a", "sub"]) {
      await c.page.locator(`#treelist .noderow:has(.nname:text-is("${name}")) .node`).click();
      await c.page.locator("#treelist .nname", { hasText: name === "ws-a" ? "sub" : "deep" }).waitFor();
    }
    await c.shot("tree-nested");
    await assertAccessible(c.page, "tree-nested");
    // The tree is a list of rows with their nesting level, not a tree with a stray button inside.
    const list = (await axNodesWithRole(c.page, "list")).find((node) => node.name === "workspace directories");
    assert.ok(list && list.children.length >= 4, "the directory list has its rows");
    assert.deepEqual(
      list.children.filter((child) => child.role !== "listitem"),
      [],
    );
    await assertTreeRows(c.page);
  });

  test(`${scheme}: a tab strip with several groups, one folded, has no violations and holds real tabs`, async () => {
    for (const dir of ["ws-a", "ws-b", "ws-c", "ws-a", "ws-b"]) await openShell(c, dir);
    // Nothing folds on its own: fold ws-a by hand, then check both kinds exist.
    await c.page.locator('.tabgroup-toggle[title$="/ws-a"]').click();
    await until(
      "the ws-a group to fold",
      async () => (await c.page.locator("#tabs .tabgroup.collapsed").count()) === 1,
    );
    assert.ok((await c.page.locator("#tabs .tabgroup:not(.collapsed)").count()) >= 1, "and one is open");
    await c.shot("tabs");
    await assertAccessible(c.page, "tabs");
    await assertTablistsHoldOnlyTabs(c.page, 2);
  });

  test(`${scheme}: the Servers drawer with a server view has no violations`, async () => {
    await c.page.locator("#servers summary").click();
    await c.page.locator("#servernew").selectOption("srv");
    await c.page.getByRole("tab", { name: /Test server/ }).waitFor();
    await c.shot("servers");
    await assertAccessible(c.page, "servers");
    await assertTablistsHoldOnlyTabs(c.page, 1);
    await c.page.locator("#servers summary").click();
  });

  test(`${scheme}: the launcher menu has no violations`, async () => {
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menu").waitFor();
    await c.shot("menu");
    await assertAccessible(c.page, "menu");
    await c.page.keyboard.press("Escape");
  });

  test(`${scheme}: hovered controls keep AA text contrast`, async () => {
    const targets = [
      ["window Close", c.page.locator("#desktopmenubar .winclose")],
      ["menu button", c.page.locator("#desktopmenubar [data-menu=File]")],
      ["tab close", c.page.locator("#tabs .tab:visible .x").first()],
      ["tree more", c.page.locator("#treelist .more").first()],
      ["new tab", c.page.locator("#addtab")],
    ];
    for (const [name, locator] of /** @type {[string, import("playwright-core").Locator][]} */ (targets)) {
      const got = await hoverContrast(locator);
      assert.ok(got >= 4.5, `${name} hovered: contrast ${got.toFixed(2)}:1 (${scheme}), needs 4.5:1`);
    }
  });

  test(`${scheme}: the config editor has no violations`, async () => {
    await c.page.locator("#treeconfig").click();
    await c.page.getByRole("listbox").waitFor();
    await c.shot("config-editor");
    await assertAccessible(c.page, "config-editor");
    await c.page.keyboard.press("Escape");
    await until("the dialog to close", async () => (await c.page.getByRole("dialog").count()) === 0);
  });

  test(`${scheme}: keyboard-only pass: every Tab stop has a focus ring and a 24x24 target`, async () => {
    await c.page.locator("#servers summary").click(); // open the drawer: its controls are stops too
    await c.page.locator("#servers[open] #servertools").waitFor();
    // Tab never leaves a terminal (it is typed into the shell), so each walk ends at the first one.
    const walks = [
      ["menu bar to the first terminal", c.page.locator("#desktopmenubar [data-menu=File]")],
      ["Servers drawer to its terminal", c.page.locator("#servers summary")],
    ];
    const stops = [];
    const problems = [];
    for (const [, start] of /** @type {[string, import("playwright-core").Locator][]} */ (walks)) {
      await start.focus();
      for (let i = 0; i < TAB_STOP_LIMIT; i++) {
        await c.page.keyboard.press("Tab");
        const stop = await c.page.evaluate(() => {
          const node = document.activeElement;
          if (!(node instanceof HTMLElement) || node.closest(".xterm")) return null;
          const style = getComputedStyle(node);
          const box = node.getBoundingClientRect();
          const name = node.getAttribute("aria-label") ?? node.textContent?.trim().slice(0, 24) ?? "";
          return {
            name: `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""} "${name}"`,
            ring: style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0,
            w: box.width,
            h: box.height,
          };
        });
        if (!stop) break;
        stops.push(stop.name);
        if (!stop.ring) problems.push(`no focus ring: ${stop.name}`);
        if (stop.w < MIN_TARGET || stop.h < MIN_TARGET) problems.push(`target ${stop.w}x${stop.h}: ${stop.name}`);
      }
    }
    for (const must of [
      "Minimize",
      "collapse workspace",
      "Sessions and launchers",
      "2 tabs",
      "close tab",
      "Start server",
    ]) {
      assert.ok(
        stops.some((name) => name.includes(must) || name.toLowerCase().includes(must)),
        `the walk never reached "${must}"; it saw:\n${stops.join("\n")}`,
      );
    }
    assert.deepEqual(problems, []);
  });
}
