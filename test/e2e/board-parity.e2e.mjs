// Native-size scenes retain keyboard operability and the same ticket disclosure at both resolutions.
// Cold and warm fixture art uses the authentic server routes and unchanged indexed bytes.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { STAGES } from "../../public/lib/kinds.js";
import { startHomeFixture } from "../board-art-fixtures.mjs";
import { board, cwResponse, ticket } from "../board-fixtures.mjs";
import { assertAccessible } from "./axe.mjs";
import { installBoardWorkProbe, parityPack, revealBoard } from "./board-parity-kit.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit, pressNativeKey } from "./harness.mjs";

const stages = [...STAGES, null];
const tickets = stages.map((stage, i) =>
  ticket({
    ticketId: String(100 + i),
    client: "long-client-label-for-squad-board-parity",
    stage,
    stageHighWater: stage,
    attempts: i * 3,
  }),
);
const parentLabel = "Orchestrator for the intentionally long parity client label";
tickets[0].links.historical.parent = { label: parentLabel, cwSessionId: "cw-parent-parity" };
tickets[0].links.historical.worker = {
  label: "Worker with a similarly long role label",
  cwSessionId: "cw-worker-parity",
};
tickets.push(
  ticket({
    ticketId: "parity-ticket-with-a-long-identity",
    status: "pending",
    stage: "review",
    stageHighWater: "finalize",
  }),
  ...Array.from({ length: 4 }, (_, i) =>
    ticket({
      ticketId: String(200 + i),
      stage: "finalize",
      stageHighWater: "finalize",
      recommend: "STOP",
      attempts: 9,
    }),
  ),
);

for (const [width, height] of [
  [1920, 1080],
  [2560, 1440],
]) {
  test(`native ${width}x${height} board capture and cache reuse`, async (t) => {
    const pack = await parityPack();
    const home = await startHomeFixture({ pack });
    t.after(() => home.close());
    const cache = await mkdtemp(join(tmpdir(), "cockpit-parity-"));
    t.after(() => rm(cache, { recursive: true, force: true }));
    const options = {
      displaySize: { width: width + 160, height: height + 160 },
      contentSize: { width, height },
      env: { COCKPIT_ART_URL: home.url, XDG_CACHE_HOME: cache },
      stubs: { claude: "#!/bin/sh\necho '[]'\n" },
      workspaceDirs: ["alpha"],
      launchers: [{ id: "sh", label: "Shell", command: null }],
    };
    const c = await launchCockpit(options);
    t.after(() => c.close());
    const { page } = c;
    assert.deepEqual(await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize()), [
      width,
      height,
    ]);
    assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]), [width, height, 1]);
    const snapshot = board({ tickets });
    snapshot.clients[0].tag = "operator hold";
    await page.route("**/api/cw?*", (route) => route.fulfill({ json: cwResponse(snapshot) }));
    await page.emulateMedia({ colorScheme: width === 1920 ? "light" : "dark", reducedMotion: "no-preference" });
    const work = await installBoardWorkProbe(page);
    await openShell(c, "alpha");
    await page.locator("#addtab").click();
    await page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    const row = page.getByRole("button", { name: /Ticket 100/ });
    await row.waitFor();
    await until("fixture art downloaded and drawn", async () => home.counts.assets > 0 && (await work()).paints > 8);
    await row.focus();
    await page.keyboard.press("Enter");
    assert.equal(await row.getAttribute("aria-expanded"), "true");
    assert.equal(await row.evaluate((el) => el.matches(":focus-visible")), true);
    assert.equal(await page.getByText(`Last known: ${parentLabel} (cw-parent-parity)`, { exact: true }).count(), 1);
    const bounds = await row.boundingBox();
    assert.ok(bounds.width >= 24 && bounds.height >= 24);
    await assertAccessible(page, `board-parity-${width}`);
    const capture = await readFile(await c.shot(`native-${width}x${height}`));
    assert.deepEqual([capture.readUInt32BE(16), capture.readUInt32BE(20)], [width, height]);
    const cold = { ...home.counts };
    const downloaded = cold.assets;
    assert.equal(downloaded, pack.index.files.length);
    const verifyPack = async (page) => {
      const token = new URL(page.url()).searchParams.get("t");
      const get = (path) => page.request.get(new URL(`/api/board-art/${path}?t=${token}`, page.url()).href);
      const index = await get("index.json");
      assert.equal(index.status(), 200);
      assert.deepEqual(await index.json(), pack.index);
      for (const [path, bytes] of pack.assets) {
        const response = await get(`${pack.index.revision}/${path}`);
        assert.equal(response.status(), 200);
        assert.deepEqual(await response.body(), bytes);
      }
    };
    await verifyPack(page);
    await pressNativeKey(c.app, "Control+=");
    await until("native zoom increases", () => page.evaluate(() => devicePixelRatio > 1));
    await assertAccessible(page, `board-parity-zoom-${width}`);
    // CDP screenshots at native zoom can crop to the CSS viewport. Capture the complete
    // BrowserWindow as well, without changing the default shot behaviour for other suites.
    const zoomed = await c.shot(`zoom-${width}`);
    const nativeZoom = Buffer.from(
      await c.app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"),
      ),
      "base64",
    );
    assert.deepEqual([nativeZoom.readUInt32BE(16), nativeZoom.readUInt32BE(20)], [width, height]);
    await writeFile(join(dirname(zoomed), `zoom-native-${width}.png`), nativeZoom);
    assert.ok(await page.locator(".board-list").evaluate((el) => el.scrollWidth <= el.clientWidth));
    await pressNativeKey(c.app, "Control+0");
    await until("native zoom resets", () => page.evaluate(() => devicePixelRatio === 1));
    const roster = page.locator(".board-inspection summary").first();
    await roster.focus();
    await page.keyboard.press("Enter");
    assert.ok(await roster.evaluate((el) => /** @type {HTMLDetailsElement} */ (el.parentElement).open));
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Close Squad board" }).click();
    await revealBoard(page);
    await row.waitFor();
    const reopenPaint = (await work()).paints;
    await until("reopened board draws", async () => (await work()).paints > reopenPaint + 8);
    assert.equal(home.counts.assets, downloaded);
    t.diagnostic(
      `Pack ${pack.index.revision}, ${pack.assets.size} assets, cold ${JSON.stringify(cold)}, warm ${JSON.stringify(home.counts)}`,
    );
    await page.locator(".squad-board .movebtn").click();
    await page.locator("#menu:not([hidden]) [role='menuitem']").last().click();
    await page.locator(".tabview.active .xterm").waitFor();
    assert.equal(await row.getAttribute("aria-expanded"), "true");
    await assertAccessible(page, `board-parity-split-${width}`);
    await c.shot(`split-${width}`);
    await page.getByRole("button", { name: "Close Squad board" }).click();
    await revealBoard(page);
    await row.waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await row.scrollIntoViewIfNeeded();
    await row.focus();
    const touch = await page.context().newCDPSession(page);
    await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    const tap = await row.boundingBox();
    const wasExpanded = await row.getAttribute("aria-expanded");
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: tap.x + tap.width / 2, y: tap.y + tap.height / 2, id: 1 }],
    });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await until(
      "touch toggled the ticket disclosure",
      async () => (await row.getAttribute("aria-expanded")) !== wasExpanded,
    );
    assert.ok(
      await row.evaluate((el) => el.getBoundingClientRect().width >= 24 && el.getBoundingClientRect().height >= 24),
    );
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await page.locator(".board-list").evaluate((el) => el.scrollWidth <= el.clientWidth));
    await assertAccessible(page, `board-parity-phone-${width}`);
    await c.shot(`phone-${width}`);
    await c.close();
    await home.close();
    const offline = await launchCockpit(options);
    t.after(() => offline.close());
    await offline.page.emulateMedia({ colorScheme: width === 1920 ? "light" : "dark", reducedMotion: "no-preference" });
    await offline.page.route("**/api/cw?*", (route) => route.fulfill({ json: cwResponse(snapshot) }));
    const offlineWork = await installBoardWorkProbe(offline.page);
    await revealBoard(offline.page);
    await offline.page.locator(".board-row").first().waitFor();
    await verifyPack(offline.page);
    await until("cached art drives offline draws", async () => (await offlineWork()).paints > 8);
    assert.equal(home.counts.assets, downloaded);
    await assertAccessible(offline.page, `board-parity-offline-${width}`);
    await offline.shot(`offline-${width}`);
  });
}
