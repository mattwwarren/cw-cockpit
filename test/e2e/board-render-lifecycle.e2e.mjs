// Before reveal, no board-owned art demand or subscriptions.
// While backgrounded, minimized or without a drawable area, no board work.
// Reveal resumes from the latest publication with a single loop. Close releases the pane.
// A provisional ticket clears a replaced gate selection, and a returning gate is collapsed.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startHomeFixture } from "../board-art-fixtures.mjs";
import { board, cwResponse, ticket } from "../board-fixtures.mjs";
import { renderArtPack } from "../replay/board-render-art.mjs";
import { assertAccessible } from "./axe.mjs";
import {
  boardListenerCounts,
  boardPollState,
  countRequests,
  installBoardListenerProbe,
  waitForBoardClosed,
} from "./board-kit.mjs";
import { sleep, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("board defers art demand until reveal and disposes subscriptions", async (t) => {
  const c = await launchCockpit();
  t.after(() => c.close());
  const { page } = c;
  await installBoardListenerProbe(page);
  await page.reload();
  const requests = countRequests(page, "**/api/board-art/index.json?*");
  await page.route("**/api/cw?*", (route) => route.fulfill({ json: cwResponse(board({ tickets: [ticket()] })) }));
  assert.equal(await page.locator(".squad-board").count(), 0);
  assert.equal(requests.count(), 0);
  await page.locator("#addtab").click();
  await page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  await until("art demand after reveal", () => requests.count() === 1, 3000);
  await page.getByRole("button", { name: "Close Squad board" }).click();
  await waitForBoardClosed(page);
  assert.equal((await boardListenerCounts(page)).active, 0);
});

test("a real minimized or background board stops callbacks and paints and resumes once", async (t) => {
  const home = await startHomeFixture({ pack: renderArtPack() });
  t.after(() => home.close());
  const cache = await mkdtemp(join(tmpdir(), "cockpit-render-lifecycle-"));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const c = await launchCockpit({ env: { COCKPIT_ART_URL: home.url, XDG_CACHE_HOME: cache } });
  t.after(() => c.close());
  const { page } = c;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const getStyleCount = async () =>
    (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "RecalcStyleCount")?.value ?? 0;
  await page.evaluate(() => {
    const counts = { schedules: 0, canceled: 0, delivered: 0, paints: 0, largestQueue: 0 };
    Reflect.set(window, "__boardWorkCounts", counts);
    const active = new Set();
    const request = window.setTimeout;
    const cancel = window.clearTimeout;
    const fill = CanvasRenderingContext2D.prototype.fillRect;
    Reflect.set(window, "setTimeout", (fn, delay, ...args) => {
      if (typeof fn !== "function" || !new Error().stack?.includes("/board-schedule.js"))
        return request(fn, delay, ...args);
      counts.schedules++;
      const id = request(() => {
        active.delete(id);
        counts.delivered++;
        fn(...args);
      }, delay);
      active.add(id);
      counts.largestQueue = Math.max(counts.largestQueue, active.size);
      return id;
    });
    window.clearTimeout = (id) => {
      if (active.delete(id)) counts.canceled++;
      return cancel(id);
    };
    CanvasRenderingContext2D.prototype.fillRect = function (x, y, w, h) {
      if (
        this.canvas.classList?.contains("board-canvas") &&
        x === 0 &&
        y === 0 &&
        w === this.canvas.width &&
        h === this.canvas.height
      )
        counts.paints++;
      return fill.call(this, x, y, w, h);
    };
  });
  const counts = () => page.evaluate(() => Reflect.get(window, "__boardWorkCounts"));
  const ticketOne = ticket({ ticketId: "63", attempts: 9 });
  const ticketTwo = ticket({ ticketId: "64", stage: "review" });
  let response = cwResponse(board({ tickets: [ticketOne, ticketTwo] }));
  await page.route("**/api/cw?*", (route) => route.fulfill({ json: response }));
  const indexRequests = countRequests(page, "**/api/board-art/index.json?*");
  await until("controlled board publication", async () => (await boardPollState(page)).instanceId === "instance-a");
  if (await page.locator("#cockpit").evaluate((el) => /** @type {HTMLDetailsElement} */ (el).open))
    await page.locator("#cockpit summary").click();
  await page.locator("#treecollapse").click();
  await page.locator("#addtab").click();
  await page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  await until("visible art-driven board paints", async () => (await counts()).paints >= 8);
  assert.equal(indexRequests.count(), 1);
  assert.equal(home.counts.index, 1);
  assert.ok(home.counts.assets > 0);
  const visible = await counts();
  assert.ok(visible.delivered > 0);
  assert.equal(visible.largestQueue, 1);
  const row = page.getByRole("button", { name: /cockpit.*Ticket 63/ });
  const canvas = page.locator(".board-canvas");
  const box = await canvas.boundingBox();
  const scale = Math.min(box.width / 640, box.height / 360);
  const bodyPoint = { x: (box.width - 640 * scale) / 2 + 57 * scale, y: (box.height - 360 * scale) / 2 + 191 * scale };
  await canvas.click({ position: bodyPoint });
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  await page.keyboard.press("Control+Shift+N");
  await page.locator(".tabview.active textarea.note-text").waitFor();
  const hidden = await counts();
  assert.ok(hidden.canceled > visible.canceled);
  response = cwResponse(board({ sequence: 2, tickets: [ticketTwo] }));
  const ordinal = (await boardPollState(page)).cwOrdinal;
  await until("accepted update during hide", async () => (await boardPollState(page)).cwOrdinal > ordinal);
  await sleep(500);
  const styles = await getStyleCount();
  await sleep(3000);
  const afterHide = await counts();
  assert.deepEqual(afterHide, hidden);
  const stylesWhileHidden = (await getStyleCount()) - styles;
  assert.ok(stylesWhileHidden < 45, `hidden board style recalculations in 3s: ${stylesWhileHidden}`);
  t.diagnostic(`Hidden board: 0 deliveries, 0 paints, ${stylesWhileHidden} additional style recalculations in 3s`);
  await page.keyboard.press("Control+Shift+O");
  await until("resumed board paints", async () => (await counts()).paints > hidden.paints);
  assert.equal(await row.count(), 0);
  assert.equal(
    await page.locator(".squad-board [aria-live='polite']").textContent(),
    "Ticket 63 for cockpit is no longer on the board.",
  );
  await canvas.click({ position: bodyPoint });
  assert.equal(await page.getByRole("button", { name: /cockpit.*Ticket 64/ }).getAttribute("aria-expanded"), "false");

  await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
  await until("window minimized", () =>
    c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()),
  );
  // The Electron Playwright loader disables window occlusion. Supply the visibility
  // event if this harness keeps its real minimized window visible to the page.
  const needsVisibilityEvent = await page.evaluate(() => !document.hidden);
  if (needsVisibilityEvent) {
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    t.diagnostic(
      "Playwright kept the minimized document visible; supplied the visibility event after native minimize.",
    );
  }
  const minimized = await counts();
  await sleep(650);
  assert.deepEqual(await counts(), minimized);
  await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
  if (needsVisibilityEvent) {
    await page.evaluate(() => {
      Reflect.deleteProperty(document, "hidden");
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }
  await until("paint resumed after minimize", async () => (await counts()).paints > minimized.paints);
  await canvas.evaluate((element) => {
    element.style.display = "none";
  });
  await until("zero-area cancellation", async () => (await counts()).canceled > minimized.canceled);
  const zero = await counts();
  await sleep(250);
  assert.deepEqual(await counts(), zero);
  await canvas.evaluate((element) => {
    element.style.display = "";
  });
  await until("paint resumed after zero area", async () => (await counts()).paints > zero.paints);
  assert.equal((await counts()).largestQueue, 1);
  await page.getByRole("button", { name: "Close Squad board" }).click();
  const closed = await counts();
  await sleep(400);
  assert.deepEqual(await counts(), closed);
});

test("renderer cancels controlled queued draws and rejects late decoded art", async (t) => {
  const c = await launchCockpit();
  t.after(() => c.close());
  const { page } = c;
  const files = ["board-fixtures.mjs", "board-scheduler-fixtures.mjs", "board-browser-art-fixtures.mjs"];
  for (const file of files) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    await page.route(`**/fixture/${file}`, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: source.replace("../public/lib/", "../lib/"),
      }),
    );
  }
  const pack = renderArtPack();
  const result = await page.evaluate(
    async ({ index, files }) => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
      const [{ createBoardSchedule }, { createBoardArt }, { scheduleFixture }, { artDouble }] = await Promise.all(
        [
          "features/board-schedule.js",
          "features/board-art.js",
          "fixture/board-scheduler-fixtures.mjs",
          "fixture/board-browser-art-fixtures.mjs",
        ].map((path) => import(new URL(path, base).href)),
      );
      const time = scheduleFixture();
      let paints = 0;
      const schedule = createBoardSchedule({
        ...time,
        draw: (now) => {
          paints++;
          return now;
        },
      });
      const fake = artDouble({ index, assets: new Map(files.map(({ path, bytes }) => [path, new Uint8Array(bytes)])) });
      let notifications = 0;
      const art = createBoardArt({
        ...fake,
        changed: () => {
          notifications++;
          schedule.invalidate();
        },
      });
      const until = async (check) => {
        for (let i = 0; i < 100; i++) {
          if (check()) return;
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        throw new Error("Timed out waiting for controlled browser art");
      };
      try {
        schedule.setVisible(true);
        art.setVisible(true);
        fake.holdDecode(true);
        art.demand([{ key: "a", client: "cockpit", ticketId: "63", from: 1, to: 2 }]);
        await until(() => fake.held.length === 3);
        time.deliver();
        const before = { paints, notifications, delivered: time.counts.delivered };
        schedule.setVisible(false);
        art.setVisible(false);
        time.advance(10);
        time.deliver();
        time.deliverStale();
        fake.holdDecode(false);
        for (const release of fake.held.splice(0)) release();
        await until(() => fake.counts.closed === 3);
        const after = { paints, notifications, delivered: time.counts.delivered };
        schedule.setVisible(true);
        art.setVisible(true);
        await until(() => art.lookup("a", 1, 2)?.images[2]);
        return { before, after, pendingOnResume: time.queued.size, canceled: time.counts.canceled };
      } finally {
        schedule.dispose();
        art.dispose();
      }
    },
    { index: pack.index, files: [...pack.assets].map(([path, bytes]) => ({ path, bytes: [...bytes] })) },
  );
  assert.deepEqual(result.after, result.before);
  assert.ok(result.before.paints > 0);
  assert.ok(result.canceled > 0);
  assert.equal(result.pendingOnResume, 1);
});

test("a ticket replacing a selected gate-only row clears the selection", async (t) => {
  const c = await launchCockpit();
  t.after(() => c.close());
  const pending = ticket({ client: "alpha" });
  const initial = board({ tickets: [pending] });
  initial.clients[0].tickets = [];
  initial.clients[0].attention = "blocked";
  let response = cwResponse(initial);
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: response }));
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  const pane = c.page.locator(".squad-board");
  const gate = pane.locator(".board-row").filter({ hasText: "Client gate" });
  await gate.focus();
  await c.page.keyboard.press("Enter");
  assert.equal(await gate.getAttribute("aria-expanded"), "true");

  const withTicket = board({ sequence: 2, tickets: [pending] });
  withTicket.roster.state = "provisional";
  withTicket.clients[0].attention = "blocked";
  response = cwResponse(withTicket);
  await gate.waitFor({ state: "detached" });
  assert.equal(
    await c.page.evaluate(async () => {
      const source = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
      const { state } = await import(new URL("core/state.js", source).href);
      return state.boardSelection;
    }),
    null,
  );
  assert.equal(await pane.getByRole("heading").evaluate((el) => el.matches(":focus-visible")), true);
  assert.equal(await pane.locator("[aria-live='polite']").textContent(), "");
  await assertAccessible(c.page, "board-gate-replaced-by-ticket");
  await c.shot("board-gate-replaced-by-ticket");
  response = cwResponse({ ...initial, sequence: 3 });
  await gate.waitFor();
  assert.equal(await gate.getAttribute("aria-expanded"), "false");
  await assertAccessible(c.page, "board-gate-returned");
  await c.shot("board-gate-returned");
});
