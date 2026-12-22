// Acceptance criteria for launch-time argument values:
//  - A launcher argument containing {{name}} asks for that value before starting the session.
//  - The labelled dialog supports keyboard entry, shows a visible focus indicator, and is axe-clean.
//  - The dialog fits the narrowest supported app window without horizontal overflow.
//  - A submitted value stays inside its argv element (including spaces and shell-looking text).
//  - Esc cancels without launching and returns focus to the control that opened the launcher menu.

import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

let c;
before(async () => {
  c = await launchCockpit({
    cwFixtures: true,
    workspaceDirs: ["project"],
    // Larger than the app's 1280x800 window: Chromium shrinks a window that exactly matches the screen by 1px.
    displaySize: { width: 1440, height: 900 },
    launchers: [
      {
        id: "client-tool",
        label: "Client Tool",
        env: { CLIENT: "{{client}}" },
        command: [
          "node",
          "-e",
          "console.log(process.env.CLIENT === process.argv[2] && JSON.stringify(process.argv.slice(1))); setTimeout(() => {}, 30000)",
          "--",
          "--client",
          "{{client}}",
        ],
      },
    ],
  });
  assert.equal(await c.page.evaluate(() => innerWidth), 1280, "the window opens at its default width");
});
after(async () => {
  await c?.close();
});
afterEach(async () => {
  await c?.page.evaluate(() =>
    document.querySelectorAll("dialog.launch-values").forEach((dialog) => {
      if (dialog instanceof HTMLDialogElement) dialog.close();
    }),
  );
  await c?.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.unmaximize();
    win?.setSize(1280, 800);
  });
  if (c) await until("the default window width", () => c.page.evaluate(() => innerWidth === 1280));
});

async function openLauncher() {
  await c.page.waitForFunction(() => document.getElementById("cwstatus")?.textContent?.includes("cw: ok"));
  const row = c.page.locator('#treelist .noderow[data-path="project"]');
  await row.waitFor();
  await row.locator(".more").click();
  await c.page.getByRole("menuitem", { name: /^Client Tool default$/ }).click();
  const dialog = c.page.getByRole("dialog", { name: "Launch Client Tool" });
  await dialog.waitFor();
  await dialog.locator('datalist option[value="client-f"]').waitFor({ state: "attached" });
  return dialog;
}

test("typing a value launches with it kept in one argv argument", async () => {
  const dialog = await openLauncher();
  const input = dialog.getByLabel("Client", { exact: true });
  assert.equal(
    (await input.getAttribute("list")) !== null,
    true,
    "full cw client names, including idle clients, are available as suggestions",
  );
  assert.equal(await input.evaluate((node) => node === document.activeElement), true, "the first value receives focus");
  await input.fill("acme client; $(touch nope)");
  await c.shot("launch-input");
  await assertAccessible(c.page, "launch-input", { within: "dialog[open]" });
  await input.press("Enter");
  await until("the new terminal tab", async () => (await c.page.locator("#tabs .tab").count()) === 1);
  const screen = await c.waitForTerminal(/\["--client","acme client; \$\(touch nope\)"\]/);
  assert.match(screen, /\["--client","acme client; \$\(touch nope\)"\]/);
});

test("Escape cancels the launch and returns focus to the menu trigger", async () => {
  const tabsBefore = await c.page.locator("#tabs .tab").count();
  await c.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.unmaximize();
    win?.setSize(600, 800);
  });
  await until("the narrow app width", () => c.page.evaluate(() => innerWidth <= 640));
  const dialog = await openLauncher();
  const bounds = await dialog.boundingBox();
  const viewport = await c.page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(
    bounds &&
      bounds.x >= 0 &&
      bounds.y >= 0 &&
      bounds.x + bounds.width <= viewport.width &&
      bounds.y + bounds.height <= viewport.height,
    "the dialog stays inside the narrow viewport",
  );
  await c.shot("launch-input-narrow");
  await c.page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await c.page.locator("#tabs .tab").count(), tabsBefore);
  const trigger = c.page.locator('#treelist .noderow[data-path="project"] .more');
  await until("focus to return to the menu trigger", () => trigger.evaluate((node) => node === document.activeElement));
  assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
});
