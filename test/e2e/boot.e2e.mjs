import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { until, waitForPrompt } from "./flows.mjs";
import { launchCockpit, pressInTerminal } from "./harness.mjs";

let c;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha", "beta"] });
});
after(async () => {
  await c?.close();
});
// Tests share one app but not each other's leftovers: whatever an earlier test (or its failure) left
// open, every test starts with no dialog on screen, so none depends on running after another.
beforeEach(async () => {
  const dialog = c.page.locator("dialog[open]");
  await until("no dialog to be open", async () => {
    if ((await dialog.count()) === 0) return true;
    await c.page.keyboard.press("Escape");
    return false;
  });
});

test("boots hermetically: tree shows the temp workspace, not the operator's", async () => {
  // children load asynchronously after the root row (app.js ~1872-1876)
  await c.page.locator("#treelist .nname", { hasText: "alpha" }).waitFor();
  const names = await c.page.locator("#treelist .nname").allTextContents();
  assert.ok(names.includes("alpha") && names.includes("beta"), names.join(","));
  await c.shot("boot");
});
test("main window has no serious accessibility violations", async () => {
  // Scan a settled rail: the cw feed (stubbed to fail) has reported, so the status is final.
  // (The status lives in a collapsed section, so wait on its text, not its visibility.)
  await c.page.waitForFunction(() => document.getElementById("cwstatus")?.title.includes("hermetic e2e harness"));
  await assertAccessible(c.page, "main");
});
test("config editor opens, is accessible, and Esc returns focus to the gear", async () => {
  await c.page.locator("#treeconfig").click();
  await c.page.getByRole("dialog").waitFor();
  // Scan and screenshot the loaded editor, not its "Loading..." state (different colours).
  await c.page.getByRole("listbox").waitFor();
  await c.shot("config-editor");
  await assertAccessible(c.page, "config-editor");
  await c.page.keyboard.press("Escape");
  assert.equal(await c.page.evaluate(() => document.activeElement?.id), "treeconfig");
});
test("launching a shell opens a tab with a live terminal", async () => {
  const tabsBefore = await c.page.locator("#tabs .tab").count();
  await c.page.locator("#treelist .noderow", { hasText: "alpha" }).locator(".node").dblclick();
  await until("a new tab", async () => (await c.page.locator("#tabs .tab").count()) > tabsBefore);
  await c.page.locator(".tabview.active .pane.focused .xterm").first().waitFor();
  await waitForPrompt(c); // typing before the socket opens is dropped
  // Live, not just drawn: a command typed into the pane runs in the real shell behind it.
  await pressInTerminal(c.page, "Enter");
  await c.page.keyboard.type("echo e2e-$((40 + 2))");
  await c.page.keyboard.press("Enter");
  await c.waitForTerminal(/^e2e-42$/m); // the output line, not the typed command line
  await c.shot("terminal");
});
