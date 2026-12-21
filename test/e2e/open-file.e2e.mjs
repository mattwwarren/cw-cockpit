// + > Open file and the shortcut focus a path field. Esc restores the opener.
// Invalid paths stay editable. Absolute and workspace-relative paths open a
// read-only tab, repeat opens reuse it, and the dialog fits a phone.
// Source displays literal markup and updates alongside the rendered view.
import assert from "node:assert/strict";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { tabCount } from "./pane-kit.mjs";
import { untilFrameShows, writeWorkspaceFile } from "./preview-kit.mjs";

test("open a workspace file by path", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  const { page } = c;
  try {
    const path = writeWorkspaceFile(c, "alpha/my report.html", "<h1>Report</h1>");
    writeWorkspaceFile(c, "alpha/test.md", "# Notes");
    await openShell(c, "alpha");
    const field = page.getByRole("textbox", { name: "File path" });
    const shortcut = () => page.keyboard.press("Control+Alt+o");
    await shortcut();
    await field.waitFor({ timeout: 3000 });
    assert.ok(await field.evaluate((e) => e === document.activeElement));
    await c.shot("dialog");
    await assertAccessible(page, "open-file");
    await page.keyboard.press("Escape");
    await page.locator(".xterm textarea:focus").waitFor();
    await page.locator("#addtab").click();
    await page.getByRole("menuitem", { name: "Open file…" }).click();
    await field.fill("missing.md");
    await field.press("Enter");
    await page
      .getByText(/not found/i)
      .first()
      .waitFor();
    await c.shot("missing");
    await assertAccessible(page, "open-file-missing");
    await field.fill(path);
    await field.press("Enter");
    await untilFrameShows(c, "Report");
    const source = page.locator(".tabview.active .preview-source");
    const showSource = page.getByRole("button", { name: "Show source" });
    await showSource.press("Enter");
    assert.equal(await source.textContent(), "<h1>Report</h1>");
    assert.equal(await source.locator("h1").count(), 0);
    await c.shot("source");
    await assertAccessible(page, "preview-source");
    await page.getByRole("button", { name: "Show rendered" }).click();
    await shortcut();
    await field.fill("alpha/my report.html");
    await field.press("Enter");
    await field.waitFor({ state: "hidden" });
    assert.equal(await tabCount(c), 2);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#addtab").click();
    await page.getByRole("menuitem", { name: "Open file…" }).click();
    await field.fill("alpha/test.md");
    await c.shot("phone");
    await assertAccessible(page, "open-file-phone");
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await untilFrameShows(c, "Notes");
    await showSource.click();
    assert.equal(await source.textContent(), "# Notes");
    writeWorkspaceFile(c, "alpha/test.md", "# Updated");
    await source.filter({ hasText: "# Updated" }).waitFor();
    await page.getByRole("button", { name: "Show rendered" }).click();
    await untilFrameShows(c, "Updated");
    await c.shot("rendered-phone");
  } finally {
    await c.close();
  }
});
