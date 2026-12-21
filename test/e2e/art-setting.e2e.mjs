// General rejects invalid art origins, saves by keyboard and explains when the change applies.
// A fresh app with the saved setting and no shell override downloads only on board open.
// At phone width the setting can be cleared and saved without touching launcher commands.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { makePack, startHomeFixture } from "../board-art-fixtures.mjs";
import { board, cwResponse, ticket } from "../board-fixtures.mjs";
import { assertAccessible } from "./axe.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("save a board art server in General and use it on the next launch", async (t) => {
  const pack = makePack();
  const home = await startHomeFixture({ pack });
  const cache = mkdtempSync(join(tmpdir(), "art-setting-"));
  t.after(async () => {
    await home.close();
    rmSync(cache, { recursive: true, force: true });
  });
  const env = { XDG_CACHE_HOME: cache };
  const first = await launchCockpit({ env });
  const { page } = first;
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  let saved;
  try {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.locator("#treeconfig").click();
    await page.getByRole("option", { name: "General" }).click();
    const input = page.getByLabel("Art server URL");
    await input.waitFor({ timeout: 3000 });
    assert.equal(await input.inputValue(), "");
    await input.fill(`${home.url}/wrong`);
    await until("inline error", async () => (await input.getAttribute("aria-invalid")) === "true");
    const save = page.getByRole("button", { name: "Save", exact: true });
    assert.ok(await save.isDisabled());
    await first.shot("invalid");
    await assertAccessible(page, "invalid art origin");
    await input.fill(home.url);
    await until("valid origin", () => save.isEnabled());
    await page.getByText(/Restart Cockpit after saving. COCKPIT_ART_URL takes precedence/).waitFor();
    await first.shot("general");
    await assertAccessible(page, "art server setting");
    await input.press("Control+s");
    await until("saved origin", () => read(first.configPath).artServerUrl === home.url);
    saved = read(first.configPath);
    assert.equal(home.counts.index, 0);
  } finally {
    await first.close();
  }
  const second = await launchCockpit({ env, artServerUrl: saved.artServerUrl });
  try {
    const p = second.page;
    await p.route("**/api/cw?*", (route) => route.fulfill({ json: cwResponse(board({ tickets: [ticket()] })) }));
    assert.equal(home.counts.index, 0);
    const download = p.waitForResponse((r) =>
      r.url().includes(`/api/board-art/${pack.index.revision}/background.png?`),
    );
    await p.keyboard.press("Control+Shift+O");
    assert.ok((await download).ok());
    assert.equal(home.counts.index, 1);
    // The fixture has four identical sprites, so the cache fetches their digest once.
    assert.equal(home.counts.assets, new Set(pack.index.files.map((file) => file.sha256)).size);
    await p.setViewportSize({ width: 390, height: 844 });
    await p.emulateMedia({ colorScheme: "light" });
    await p.locator("#treeconfig").click();
    await p.getByRole("option", { name: "General" }).click();
    const input = p.getByLabel("Art server URL");
    assert.equal(await input.inputValue(), home.url);
    await input.scrollIntoViewIfNeeded();
    await second.shot("phone");
    await assertAccessible(p, "phone art server");
    await input.fill("");
    const save = p.getByRole("button", { name: "Save", exact: true });
    await until("valid blank", () => save.isEnabled());
    const touch = await p.context().newCDPSession(p);
    await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    const rect = await save.boundingBox();
    assert.ok(rect);
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, id: 1 }],
    });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await until("cleared", () => !("artServerUrl" in read(second.configPath)));
    assert.deepEqual(read(second.configPath).launchers, saved.launchers);
  } finally {
    await second.close();
  }
});
