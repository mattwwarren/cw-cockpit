// Acceptance criteria:
// - When Cockpit and Servers are both collapsed, their top separators align across the sidebar and main panel.

import assert from "node:assert/strict";
import { test } from "node:test";
import { openShell } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("collapsed Cockpit and Servers separators align", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");

    const cockpitSummary = c.page.locator("#cockpit > summary");
    await cockpitSummary.focus();
    await cockpitSummary.press("Enter");
    await c.page.waitForFunction(() => document.querySelector("#cockpit")?.hasAttribute("open") === true);
    await cockpitSummary.press("Enter");
    await c.page.waitForFunction(() => document.querySelector("#cockpit")?.hasAttribute("open") === false);

    const serversSummary = c.page.locator("#servers > summary");
    await serversSummary.focus();
    await serversSummary.press("Space");
    await c.page.waitForFunction(() => document.querySelector("#servers")?.hasAttribute("open") === true);
    await serversSummary.press("Space");
    await c.page.waitForFunction(() => document.querySelector("#servers")?.hasAttribute("open") === false);

    const separators = await c.page.evaluate(() => ({
      cockpit: document.querySelector("#cockpit")?.getBoundingClientRect().top,
      servers: document.querySelector("#servers")?.getBoundingClientRect().top,
      cockpitOpen: document.querySelector("#cockpit")?.hasAttribute("open"),
      serversOpen: document.querySelector("#servers")?.hasAttribute("open"),
    }));
    assert.equal(separators.cockpitOpen, false, "Cockpit can be collapsed by keyboard");
    assert.equal(separators.serversOpen, false, "Servers can be collapsed by keyboard");
    assert.ok(
      Math.abs((separators.cockpit ?? 0) - (separators.servers ?? 0)) <= 1,
      `collapsed panel separators should align; Cockpit=${separators.cockpit}, Servers=${separators.servers}`,
    );
    await c.shot("collapsed-panels");
  } finally {
    await c.close();
  }
});
