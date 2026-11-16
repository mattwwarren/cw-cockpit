// The preview pane: a rendered, inert, read-only view of a workspace file.
//
// Acceptance criteria:
//  - a markdown file renders in the frame, and the page passes the axe scan with the preview open;
//  - the iframe's sandbox attribute is exactly `allow-same-origin`, and the iframe has a title;
//  - an edit to the file refreshes the content and the scroll position is kept (long document);
//  - deleting the file keeps the last text and shows a "not found" note;
//  - a script, an onerror image and a javascript: link in a previewed HTML file do not run;
//  - a file outside the workspace root shows the rule and none of its content;
//  - a click on an https link opens the system browser; a javascript: or relative link opens nothing.

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { FRAME, openPreviewPage, previewFrame, untilFrameShows, writeWorkspaceFile } from "./preview-kit.mjs";
import { stubOpenExternal } from "./terminal-cells-kit.mjs";

test("a markdown file renders in the preview and the page passes the accessibility scan", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    const path = writeWorkspaceFile(c, "alpha/notes.md", "# Release notes\n\nPlain **bold** text.\n");
    await openPreviewPage(c, path);
    await untilFrameShows(c, "Release notes");
    assert.equal(await previewFrame(c).locator("strong").textContent(), "bold");
    await assertAccessible(c.page, "preview");
    await c.shot("markdown");
  } finally {
    await c.close();
  }
});

test("the iframe is sandboxed to allow-same-origin only and has a title", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    const path = writeWorkspaceFile(c, "alpha/notes.md", "# Pinned\n");
    await openPreviewPage(c, path);
    assert.equal(await c.page.locator(FRAME).getAttribute("sandbox"), "allow-same-origin");
    assert.ok((await c.page.locator(FRAME).getAttribute("title"))?.trim(), "the iframe needs a title");
  } finally {
    await c.close();
  }
});

test("an edit refreshes the content and a long document keeps its scroll position", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    const lines = Array.from({ length: 300 }, (_, i) => `Line ${i + 1}`);
    const path = writeWorkspaceFile(c, "alpha/long.md", `# Long\n\n${lines.join("\n\n")}\n`);
    await openPreviewPage(c, path);
    await untilFrameShows(c, "Line 300");
    await previewFrame(c)
      .locator("body")
      .evaluate(() => window.scrollTo(0, 800));
    await until("the scroll to take", async () =>
      previewFrame(c)
        .locator("body")
        .evaluate(() => window.scrollY > 0),
    );
    const before = await previewFrame(c)
      .locator("body")
      .evaluate(() => window.scrollY);
    writeWorkspaceFile(c, "alpha/long.md", `# Edited\n\n${lines.join("\n\n")}\n`);
    await untilFrameShows(c, "Edited");
    const after = await previewFrame(c)
      .locator("body")
      .evaluate(() => window.scrollY);
    assert.ok(Math.abs(after - before) < 4, `scroll moved from ${before} to ${after}`);
  } finally {
    await c.close();
  }
});

test("deleting the file keeps the last text and shows a not-found note", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    const path = writeWorkspaceFile(c, "alpha/gone.md", "# Still here\n");
    await openPreviewPage(c, path);
    await untilFrameShows(c, "Still here");
    rmSync(path);
    await until("the not-found note", () =>
      c.page
        .locator(".preview-note")
        .filter({ hasText: /not found/i })
        .count()
        .then((n) => n > 0),
    );
    await untilFrameShows(c, "Still here");
  } finally {
    await c.close();
  }
});

test("script, an onerror image and a javascript: link in a previewed HTML file do not run", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    const path = writeWorkspaceFile(
      c,
      "alpha/page.html",
      `<h1>Inert</h1><script>document.title = "pwned"</script>` +
        `<img src="x" onerror="document.title = 'pwned'">` +
        `<a href="javascript:document.title = 'pwned'">go</a>`,
    );
    await openPreviewPage(c, path);
    await untilFrameShows(c, "Inert");
    assert.notEqual(await c.page.title(), "pwned");
    assert.equal(await previewFrame(c).locator("script").count(), 0);
  } finally {
    await c.close();
  }
});

test("a file outside the workspace root shows the rule and none of its content", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    const outside = join(c.root, "..", "outside-secret.md");
    writeWorkspaceFile(c, "../outside-secret.md", "# TOPSECRET-7731\n");
    await openPreviewPage(c, outside);
    await until("the root rule", async () =>
      (await c.page.locator(".preview-note, .pbody").first().textContent())?.includes("under"),
    );
    assert.ok(!(await c.page.locator(".tabview.active").textContent())?.includes("TOPSECRET-7731"));
  } finally {
    await c.close();
  }
});

test("an https link in a preview opens the system browser; javascript: and relative links open nothing", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    const opened = await stubOpenExternal(c);
    const path = writeWorkspaceFile(
      c,
      "alpha/links.md",
      "# Links\n\n[web](https://example.com/pr/4217)\n\n[js](javascript:void(0))\n\n[rel](other.md)\n",
    );
    await openPreviewPage(c, path);
    await untilFrameShows(c, "Links");
    // The sanitizer strips a javascript: href, so this anchor has no link role: it is only an anchor.
    const jsLink = previewFrame(c).locator("a", { hasText: "js" });
    assert.equal(await jsLink.getAttribute("href"), null, "a javascript: href must be stripped");
    await jsLink.click();
    await previewFrame(c).getByRole("link", { name: "rel" }).click();
    assert.deepEqual(await opened(), []);
    await previewFrame(c).getByRole("link", { name: "web" }).click();
    await until("the browser open", async () => (await opened()).includes("https://example.com/pr/4217"));
  } finally {
    await c.close();
  }
});
