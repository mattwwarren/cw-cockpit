// Acceptance criteria:
// - When a terminal shell exits cleanly, its pane closes instead of offering a dead reattach action.
// - When a configured server exits, its pane stays open and offers a keyboard-operable relaunch action.
// - Relaunch runs the configured server command again in the same server session.

import assert from "node:assert/strict";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("a cleanly exited terminal closes its tab", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    await c.page.locator(".tabview.active .pane.focused .xterm").click();
    await c.page.keyboard.type("exit");
    await c.page.keyboard.press("Enter");
    await until("the exited shell tab to close", async () => (await c.page.locator("#tabs .tab").count()) === 0);
    assert.equal(await c.page.locator("#empty").isVisible(), true);
    assert.equal(await c.page.locator(".banner.show").count(), 0, "there is no useless reattach action");
    await c.shot("terminal-closed");
  } finally {
    await c.close();
  }
});

test("an exited server offers a keyboard-operable relaunch in the same session", async () => {
  const c = await launchCockpit({
    workspaceDirs: ["project"],
    workspaceFiles: [
      {
        path: "project/scripts/server.sh",
        content: [
          "#!/bin/sh",
          'count_file="$(dirname "$0")/.run-count"',
          "count=0",
          '[ ! -f "$count_file" ] || count=$(cat "$count_file")',
          "count=$((count + 1))",
          'printf "%s\\n" "$count" > "$count_file"',
          'printf "server-run-%s\\n" "$count"',
          "exec sleep 60",
          "",
        ].join("\n"),
        mode: 0o755,
      },
    ],
    servers: [{ id: "cycle", label: "Cycle server", path: "project", command: ["scripts/server.sh"] }],
  });
  try {
    await c.page.locator("#servers summary").click();
    const start = c.page.locator("#servernew");
    await start.locator('option[value="cycle"]').waitFor({ state: "attached" });
    await start.focus();
    await start.press("ArrowDown");
    await start.press("Enter");
    await c.page.getByRole("tab", { name: /Cycle server/ }).waitFor();
    await c.waitForTerminal(/^server-run-1$/m);

    const serverView = c.page.locator("#serverviews [role=tabpanel]");
    const serverName = await serverView.getAttribute("id");
    assert.ok(serverName);
    const banner = serverView.locator(".banner");
    await serverView.locator(".xterm").click();
    await c.page.keyboard.press("Control+C");
    await until(
      "the exited server to offer relaunch",
      async () =>
        (await banner.isVisible()) && /Server exited.*Relaunch server/i.test((await banner.textContent()) ?? ""),
    );
    assert.equal(await banner.evaluate((button) => button === document.activeElement), true);
    await c.shot("server-exited");
    await assertAccessible(c.page, "server-exited");

    await c.page.keyboard.press("Enter");
    await c.waitForTerminal(/^server-run-2$/m, 15_000);
    await until("the server tab to report running", async () =>
      /Running/.test((await c.page.getByRole("tab", { name: /Cycle server/ }).textContent()) ?? ""),
    );
    assert.equal(await serverView.getAttribute("id"), serverName, "relaunch keeps the server tab and session");
    assert.equal(await banner.isVisible(), false);
    await c.shot("server-relaunched");
  } finally {
    await c.close();
  }
});
