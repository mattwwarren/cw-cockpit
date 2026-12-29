// Acceptance criteria:
// - When a configured terminal command exits, the terminal stays attached and opens a login shell.
// - The operator can use that shell, then Ctrl+D closes the pane and its tab.
// - Closing the tab also closes its view without waiting for the login shell to exit.
// - Closing the tab while the login shell is still running its startup files asks first.
// - When a configured server exits, its pane stays open and offers a keyboard-operable relaunch action.
// - Relaunch runs the configured server command again in the same server session.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { until, waitForPrompt } from "./flows.mjs";
import { focusTerminal, launchCockpit } from "./harness.mjs";

const commandLauncher = {
  id: "quick-command",
  label: "Quick command",
  command: ["node", "-e", "console.log('command-finished'); process.exit(23)"],
};

async function openCommandTerminal(c) {
  const row = c.page.locator('#treelist .noderow[data-path="alpha"]');
  await row.locator(".node").dblclick();
  await until("the command terminal tab", async () => (await c.page.locator("#tabs .tab").count()) === 1);
  await c.waitForTerminal(/command-finished[\s\S]*command exited with status 23/);
}

test("a completed terminal command leaves a login shell until Ctrl+D", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"], launchers: [commandLauncher] });
  try {
    await openCommandTerminal(c);
    await until("the command's login shell to be active", () =>
      c.tmux(["list-panes", "-F", "#{pane_current_command}|#{pane_dead}"]).includes("|0"),
    );
    assert.equal(await c.page.locator("#tabs .tab").count(), 1, "the completed command keeps its tab");
    await c.page.locator(".tabview.active .pane.focused .xterm").click();
    await c.page.keyboard.type("printf 'shell-ready\\n'");
    await c.page.keyboard.press("Enter");
    await c.waitForTerminal(/shell-ready/);
    await c.shot("command-returned-to-shell");
    await c.page.keyboard.press("Control+D");
    await until("Ctrl+D to close the shell tab", async () => (await c.page.locator("#tabs .tab").count()) === 0);
    assert.equal(await c.page.locator("#empty").isVisible(), true);
    assert.equal(await c.page.locator(".banner.show").count(), 0);
  } finally {
    await c.close();
  }
});

/**
 * Runs `body` against a cockpit whose login shell is `/bin/sh` with a home of its own, so what runs at
 * shell startup is `profile` and not the machine's `$HOME`.
 */
async function withLoginHome(profile, body) {
  const home = mkdtempSync(join(tmpdir(), "cockpit-e2e-home-"));
  try {
    writeFileSync(join(home, ".profile"), profile);
    const c = await launchCockpit({
      workspaceDirs: ["alpha"],
      launchers: [commandLauncher],
      env: { SHELL: "/bin/sh", HOME: home },
    });
    try {
      await body(c);
    } finally {
      await c.close();
    }
  } finally {
    // The harness's temp-home retry options: a helper process may still be writing into it.
    rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}

const sessions = (c) => c.tmux(["list-sessions", "-F", "#{session_name}"]).split("\n").filter(Boolean);

test("closing the tab while the login shell is still starting asks first", async () => {
  await withLoginHome("sh -c 'echo profile-running; exec sleep 300'\n", async (c) => {
    await openCommandTerminal(c);
    await c.waitForTerminal(/^profile-running$/m);
    await c.page.locator("#tabs .tab .x").click();
    const dialog = c.page.getByRole("dialog");
    await dialog.waitFor();
    assert.match((await dialog.textContent()) ?? "", /sleep|sh -c/, "the warning names the startup process");
    assert.equal(await c.page.locator("#tabs .tab").count(), 1, "the tab stays while it asks");
    await dialog.getByRole("button", { name: "Close tab" }).click();
    await until(
      "the confirmed terminal tab to leave the tab strip",
      async () => (await c.page.locator("#tabs .tab").count()) === 0,
    );
    assert.deepEqual(sessions(c), []);
  });
});

test("closing the tab remains an immediate way to close the terminal view", async () => {
  await withLoginHome("", async (c) => {
    await openCommandTerminal(c);
    // Startup files count as running work, so wait until the login shell answers before closing.
    await waitForPrompt(c);
    await focusTerminal(c.page);
    // Split so that the echo of the typed line, which appears during startup too, cannot match.
    await c.page.keyboard.type("printf 'login-%s\\n' ready");
    await c.page.keyboard.press("Enter");
    // Unanchored at the start: typed-ahead input can print after the prompt, as `$ login-ready`.
    await c.waitForTerminal(/login-ready$/m);
    await c.page.locator("#tabs .tab .x").click();
    await until(
      "the closed terminal tab to leave the tab strip",
      async () => (await c.page.locator("#tabs .tab").count()) === 0,
    );
    assert.equal(await c.page.getByRole("dialog").count(), 0, "an idle shell asks nothing");
    assert.equal(await c.page.locator("#empty").isVisible(), true);
    assert.deepEqual(sessions(c), []);
  });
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
