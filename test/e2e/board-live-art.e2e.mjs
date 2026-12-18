// A visible configured board demands art, and hiding/closing releases that lease.
// A complete delivery cannot change art until an actual evolution; during a held
// whiteout the incoming family is already selected. Reduced motion commits at the event.
// Ticket disclosure, focus, and a split terminal remain usable during delivery and failure.
// A narrow HTTP LAN board can acquire demand and use touch without attaching a session.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { deferred, makeLiveFamily } from "../board-art-fixtures.mjs";
import { board, cwResponse, ticket } from "../board-fixtures.mjs";
import { renderArtPack } from "../replay/board-render-art.mjs";
import { assertAccessible } from "./axe.mjs";
import { countRequests } from "./board-kit.mjs";
import { openShell, until, waitForPrompt } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

async function artRoutes(page) {
  const pack = renderArtPack();
  const liveMetadata = JSON.parse(makeLiveFamily().get("metadata.json").toString());
  const state = { sequence: 1, stage: "plan", status: "running", offline: false, gate: null, disabled: false };
  const alias = createHash("sha256").update("cockpit:63").digest("hex").slice(0, 16);
  const family = Number(BigInt(`0x${alias}`) % 2n) === 0 ? "a" : "b";
  const live = family === "a" ? "b" : "a";
  const leases = [],
    delivered = [];
  await page.route("**/api/cw?*", (route) => {
    const payload = board({
      sequence: state.sequence,
      tickets: [ticket({ stage: state.stage, status: state.status })],
    });
    for (const name of ["tasks", "peek"]) payload.latestSettlements[name] = { ...payload.sources[name] };
    return route.fulfill({ json: cwResponse(payload) });
  });
  await page.route("**/api/board-art/**", async (route) => {
    const path = new URL(route.request().url()).pathname.slice("/api/board-art/".length);
    if (path === "demand") {
      const body = route.request().postDataJSON();
      leases.push(body);
      return route.fulfill({ json: { ready: body.visible ? [{ client: "cockpit", ticketId: "63", alias }] : [] } });
    }
    if (path === "index.json")
      return state.disabled ? route.fulfill({ status: 503 }) : route.fulfill({ json: pack.index });
    const isLive = path.startsWith("family/");
    const name = isLive ? `${live}/${path.split("/").at(-1)}` : path.split("/").slice(1).join("/");
    if (isLive) {
      delivered.push(name);
      if (state.gate) await state.gate.promise;
      if (state.offline) return route.fulfill({ status: 404 });
    }
    if (isLive && name.endsWith(".json"))
      return route.fulfill({
        json: { ...liveMetadata, ...JSON.parse(pack.assets.get(name).toString()) },
      });
    return route.fulfill({
      body: pack.assets.get(name),
      contentType: name.endsWith(".png") ? "image/png" : "application/json",
    });
  });
  return { state, leases, delivered, baseGreen: family === "a" ? 85 : 195, liveGreen: live === "a" ? 85 : 195 };
}

async function canvasProbe(page) {
  return page.evaluateHandle(() => {
    const samples = { green: 0, white: 0, flash: 0, decoded: 0, silhouette: 0 };
    const fill = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect = function (x, y, width, height) {
      if (
        this.canvas.classList.contains("board-canvas") &&
        x === 0 &&
        y === 0 &&
        width === this.canvas.width &&
        height === this.canvas.height
      ) {
        samples.green = samples.white = samples.flash = 0;
      }
      return Reflect.apply(fill, this, [x, y, width, height]);
    };
    const colors = new WeakMap();
    const decode = window.createImageBitmap;
    window.createImageBitmap = async (source) => {
      const image = await decode(source);
      if (image.width === 16) {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 16;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        colors.set(image, ctx.getImageData(8, 9, 1, 1).data[1]);
        samples.decoded++;
      }
      return image;
    };
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
      if (this.canvas.classList.contains("board-canvas") && colors.has(image)) {
        if (this.filter === "none") samples.green = colors.get(image);
        else {
          samples.flash = this.globalAlpha;
          if (this.globalAlpha === 1) samples.white = colors.get(image);
        }
      }
      return Reflect.apply(draw, this, [image, ...args]);
    };
    const ellipse = CanvasRenderingContext2D.prototype.ellipse;
    CanvasRenderingContext2D.prototype.ellipse = function (...args) {
      if (this.canvas.classList.contains("board-canvas")) samples.silhouette++;
      return Reflect.apply(ellipse, this, args);
    };
    return samples;
  });
}
async function reveal(page) {
  await page.locator("#addtab").click();
  await page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
}
function ticketRow(page) {
  return page.locator(".board-row").filter({ hasText: "Ticket 63" });
}

test("live art waits for evolution, holds through whiteout, and releases on hide and close", async (t) => {
  const c = await launchCockpit({ workspaceDirs: ["alpha", "beta"] });
  t.after(() => c.close());
  const { page } = c;
  const { state, leases, delivered, baseGreen, liveGreen } = await artRoutes(page);
  const samples = await canvasProbe(page);
  const gate = deferred();
  state.gate = gate;
  t.after(gate.resolve);
  await page.emulateMedia({ reducedMotion: "no-preference", colorScheme: "light" });
  await openShell(c, "alpha");
  await openShell(c, "beta");
  assert.equal(leases.length, 0);
  await reveal(page);
  const row = ticketRow(page);
  await row.waitFor();
  await until(
    "visible lease and base sprite",
    async () => leases.some((l) => l.visible) && (await samples.jsonValue()).green === baseGreen,
  );
  await until("live download held", () => delivered.length > 0);
  await page.locator(".squad-board .movebtn").click();
  await page.locator("#menu:not([hidden])").waitFor();
  await page.locator("#menu [role='menuitem']").last().click();
  await until("split terminal mounted", async () => (await page.locator(".tabview.active .xterm").count()) > 0);
  await page.locator(".tabview.active .xterm").click();
  await waitForPrompt(c);
  await page.keyboard.type("echo live-art-while-held");
  await page.keyboard.press("Enter");
  await c.waitForTerminal(/^live-art-while-held$/m);
  gate.resolve();
  state.gate = null;
  await until(
    "all live PNGs decoded",
    async () => new Set(delivered).size === 5 && (await samples.jsonValue()).decoded >= 5,
  );
  await row.focus();
  await page.keyboard.press("Enter");
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  assert.equal((await samples.jsonValue()).green, baseGreen);
  await assertAccessible(page, "live-art-base");
  await c.shot("live-art-base");

  state.stage = "impl";
  state.status = "blocked_on_user";
  state.sequence++;
  await until("incoming family at held whiteout", async () => (await samples.jsonValue()).white === liveGreen, 15000);
  await assertAccessible(page, "live-art-held");
  await c.shot("live-art-held");
  state.status = "running";
  state.sequence++;
  await until(
    "incoming family revealed",
    async () => {
      const sample = await samples.jsonValue();
      return sample.green === liveGreen && sample.flash === 0;
    },
    15000,
  );
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  assert.ok(await row.evaluate((el) => el.matches(":focus-visible")));
  const box = await row.boundingBox();
  assert.ok(box.height >= 24 && box.width >= 24);
  await page.emulateMedia({ colorScheme: "dark" });
  await assertAccessible(page, "live-art-revealed");
  await c.shot("live-art-revealed");

  const first = leases.findLast((l) => l.visible);
  await page.locator("#tabs .tab").first().locator(".tabmain").click();
  await until("hidden release", () => leases.some((l) => !l.visible && l.lease === first.lease));
  const hiddenCount = leases.length;
  await reveal(page);
  await until("new visibility epoch", () =>
    leases.slice(hiddenCount).some((l) => l.visible && l.lease !== first.lease),
  );
  assert.equal((await samples.jsonValue()).green, liveGreen);
  const resumed = leases.findLast((l) => l.visible);
  await page.getByRole("button", { name: "Close Squad board" }).click();
  await until("second lease release", () => leases.some((l) => !l.visible && l.lease === resumed.lease));

  state.offline = true;
  const previous = delivered.length;
  await reveal(page);
  await until("reopened pane attempts a warm ready family", () => delivered.length > previous);
  await until("offline delivery retains base art", async () => (await samples.jsonValue()).green === baseGreen);
  await assertAccessible(page, "live-art-offline");
  await c.shot("live-art-offline");
  await page.locator("#tabs .tab").first().locator(".tabmain").click();
  await page.locator(".tabview.active .xterm").click();
  await page.keyboard.type("echo live-art-after-failure");
  await page.keyboard.press("Enter");
  await c.waitForTerminal(/^live-art-after-failure$/m);
});

test("HTTP LAN touch demand and reduced-motion selection, with disabled silhouettes on reopen", async (t) => {
  const c = await launchCockpit();
  t.after(() => c.close());
  const url = await c.startLanCompanion();
  const ready = c.app.waitForEvent("window");
  await c.app.evaluate(async ({ BrowserWindow }) => {
    const win = new BrowserWindow({
      width: 390,
      height: 844,
      webPreferences: { contextIsolation: true, partition: "live-art-phone" },
    });
    await win.loadURL("about:blank");
  });
  const page = await ready;
  const { state, leases, delivered, baseGreen, liveGreen } = await artRoutes(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto(url);
  assert.equal(await page.evaluate(() => isSecureContext), false);
  const samples = await canvasProbe(page);
  const launches = countRequests(page, "**/api/launch?*");
  async function tap(locator) {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    assert.ok(box);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  await tap(page.locator("#addtab"));
  await tap(page.getByRole("menuitem", { name: "Squad board", exact: true }));
  const row = ticketRow(page);
  await row.waitFor();
  await until(
    "LAN lease and decoded candidate",
    async () =>
      leases.some((l) => l.visible) && new Set(delivered).size === 5 && (await samples.jsonValue()).decoded >= 5,
  );
  assert.equal((await samples.jsonValue()).green, baseGreen);
  await tap(row);
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  state.stage = "impl";
  state.sequence++;
  await until(
    "reduced motion selects live immediately",
    async () => {
      const sample = await samples.jsonValue();
      return sample.green === liveGreen && sample.flash === 0;
    },
    15000,
  );
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  assert.equal(launches.count(), 0);
  await assertAccessible(page, "live-art-phone-reduced");
  await c.shot("live-art-phone-reduced", page);
  await tap(page.getByRole("button", { name: "Close Squad board" }));
  await until("phone lease release", () => leases.some((l) => !l.visible));
  const previous = leases.length;
  state.disabled = true;
  await tap(page.locator("#addtab"));
  await tap(page.getByRole("menuitem", { name: "Squad board", exact: true }));
  await row.waitFor();
  await until("silhouette on disabled board", async () => (await samples.jsonValue()).silhouette > 0);
  assert.equal(leases.length, previous);
  await assertAccessible(page, "live-art-phone-disabled");
  await c.shot("live-art-phone-disabled", page);
  await cdp.detach();
});

test("a candidate arriving during a held evolution waits for the next event", async (t) => {
  const c = await launchCockpit();
  t.after(() => c.close());
  const { page } = c;
  const { state, delivered, baseGreen, liveGreen } = await artRoutes(page);
  const gate = deferred();
  state.gate = gate;
  t.after(gate.resolve);
  const samples = await canvasProbe(page);
  await page.emulateMedia({ reducedMotion: "no-preference", colorScheme: "light" });
  await reveal(page);
  await until(
    "base art visible and live delivery held",
    async () => delivered.length > 0 && (await samples.jsonValue()).green === baseGreen,
  );
  state.stage = "impl";
  state.status = "blocked_on_user";
  state.sequence++;
  await until("base family at whiteout", async () => (await samples.jsonValue()).white === baseGreen, 15000);
  gate.resolve();
  state.gate = null;
  await until(
    "late complete family",
    async () => new Set(delivered).size === 5 && (await samples.jsonValue()).decoded >= 5,
  );
  assert.equal((await samples.jsonValue()).white, baseGreen);
  await assertAccessible(page, "live-art-late-held");
  await c.shot("live-art-late-held");
  state.status = "running";
  state.sequence++;
  await until(
    "base family revealed after late delivery",
    async () => {
      const sample = await samples.jsonValue();
      return sample.green === baseGreen && sample.flash === 0;
    },
    15000,
  );
  await assertAccessible(page, "live-art-late-revealed");
  await c.shot("live-art-late-revealed");
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  state.stage = "review";
  state.sequence++;
  await until(
    "later actual evolution commits the late family",
    async () => (await samples.jsonValue()).green === liveGreen,
    15000,
  );
  await assertAccessible(page, "live-art-later-event");
  await c.shot("live-art-later-event");
});
