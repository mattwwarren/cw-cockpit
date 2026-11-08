import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { launchCockpit } from "./harness.mjs";

let c;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha", "beta"] });
});
after(async () => {
  await c?.close();
});

test("boots hermetically: tree shows the temp workspace, not the operator's", async () => {
  // children load asynchronously after the root row (app.js ~1872-1876)
  await c.page.locator("#treelist .nname", { hasText: "alpha" }).waitFor();
  const names = await c.page.locator("#treelist .nname").allTextContents();
  assert.ok(names.includes("alpha") && names.includes("beta"), names.join(","));
  await c.shot("boot");
});
test("main window has no serious accessibility violations", async () => {
  await assertAccessible(c.page, "main");
});
test("config editor opens, is accessible, and Esc returns focus to the gear", async () => {
  await c.page.locator("#treeconfig").click();
  await c.page.getByRole("dialog").waitFor();
  await c.shot("config-editor");
  await assertAccessible(c.page, "config-editor");
  await c.page.keyboard.press("Escape");
  assert.equal(await c.page.evaluate(() => document.activeElement?.id), "treeconfig");
});
test("launching a shell opens a tab with a live terminal", async () => {
  await c.page.locator("#treelist .noderow", { hasText: "alpha" }).locator(".node").dblclick();
  await c.page.locator("#tabs .tab").first().waitFor();
  await c.page.locator(".pane .xterm").first().waitFor();
  await c.shot("terminal");
});
