// Server availability is checked in the configured project directory.
// Acceptance criteria:
// - An executable path relative to a server's project directory is enabled in Start server.
// - Selecting it starts the command from that project directory.
// - A missing relative executable stays disabled.

import assert from "node:assert/strict";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("server command availability uses its configured project directory", async () => {
  const c = await launchCockpit({
    workspaceDirs: ["project"],
    workspaceFiles: [
      {
        path: "project/scripts/demo.sh",
        content: "#!/bin/sh\nprintf 'relative-server-ready\\n'\nexec sleep 30\n",
        mode: 0o755,
      },
    ],
    servers: [
      { id: "relative", label: "Relative server", path: "project", command: ["scripts/demo.sh"] },
      { id: "missing", label: "Missing server", path: "project", command: ["scripts/not-installed.sh"] },
    ],
  });

  try {
    await c.page.locator("#servers summary").click();
    const start = c.page.locator("#servernew");
    const relative = start.locator('option[value="relative"]');
    const missing = start.locator('option[value="missing"]');
    await relative.waitFor({ state: "attached" });
    assert.equal(await relative.isDisabled(), false, "the project-relative executable is available");
    assert.equal(await missing.isDisabled(), true, "a missing executable remains unavailable");
    await assertAccessible(c.page, "server-availability");
    await start.click();
    await c.shot("relative-command-available");
    await c.page.keyboard.press("Escape");

    await start.focus();
    await start.press("ArrowDown");
    await start.press("Enter");
    await c.page.getByRole("tab", { name: /Relative server/ }).waitFor();
    await until("the relative server command to run", async () => {
      try {
        await c.waitForTerminal(/^relative-server-ready$/m, 100);
        return true;
      } catch {
        return false;
      }
    });
    await c.shot("relative-command-running");
  } finally {
    await c.close();
  }
});
