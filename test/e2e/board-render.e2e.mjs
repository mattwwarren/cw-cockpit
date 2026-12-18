// A visible board paints a selectable ticket. Pointer selection reveals and
// focuses its native row, preserves the disclosure on repeat and never opens a session.
// All eight wear pips remain visible at the bottom of the egg band at both art sizes.
// Four crowded STOP bodies stay individually pickable during gait at field edges and among WAIT neighbors.
// Overlapping WAIT pulses preserve live-pose priority and leave crowded STOP bodies pickable.
// Resting STOP bodies paint over their ordinary peers, whose fitted positions stay intact.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bindArtIdentity } from "../../public/lib/board/art-identity.js";
import { createBoardStep } from "../../public/lib/board/step.js";
import { startHomeFixture } from "../board-art-fixtures.mjs";
import { board, cwResponse, ticket } from "../board-fixtures.mjs";
import { boardFrames, interactionFrame, mixedFinalizeFrame, overlappingWaitFrame } from "../replay/board-frames.mjs";
import { renderArtPack } from "../replay/board-render-art.mjs";
import { assertAccessible } from "./axe.mjs";
import { boardPollState, countRequests } from "./board-kit.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("canvas picks focus the exact row without launching", async (t) => {
  const c = await launchCockpit();
  t.after(() => c.close());
  const { page } = c;
  const launches = countRequests(page, "**/api/launch?*");
  await page.route("**/api/cw?*", (route) =>
    route.fulfill({ json: cwResponse(board({ tickets: [ticket({ attempts: 9 })] })) }),
  );
  await page.route("**/api/board-art/index.json?*", (route) => route.fulfill({ status: 503 }));
  await until("publication before reveal", async () => (await boardPollState(page)).instanceId === "instance-a");
  await page.locator("#addtab").click();
  await page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  const pane = page.locator(".squad-board");
  const canvas = pane.locator("canvas");
  await pane.getByRole("button", { name: /cockpit.*Ticket 63/ }).waitFor();
  await canvas.waitFor({ timeout: 3000 });
  const row = pane.locator(".board-row").filter({ hasText: "Ticket 63" });
  const size = await canvas.boundingBox();
  const scale = Math.min(size.width / 640, size.height / 360);
  const position = { x: (size.width - 640 * scale) / 2 + 57 * scale, y: (size.height - 360 * scale) / 2 + 192 * scale };
  for (let i = 0; i < 2; i++) {
    await canvas.click({ position });
    assert.equal(await row.getAttribute("aria-expanded"), "true");
    assert.equal(await row.evaluate((el) => el === document.activeElement), true);
  }
  assert.equal(launches.count(), 0);
  await assertAccessible(page, "board-render-fallback");
  await c.shot("board-render-fallback");
});

async function launchWithArt(t) {
  const pack = renderArtPack();
  const cache = await mkdtemp(join(tmpdir(), "cockpit-render-art-"));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const home = await startHomeFixture({ pack });
  t.after(() => home.close());
  const c = await launchCockpit({ env: { COCKPIT_ART_URL: home.url, XDG_CACHE_HOME: cache } });
  t.after(() => c.close());
  return { c, pack, home };
}

test("a pinned C2 revision keeps other art when one requested form is missing", async (t) => {
  const { c, pack, home } = await launchWithArt(t);
  const { page } = c;
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  const { family } = await bindArtIdentity("cockpit", "63", ["a", "b"]);
  const missing = `${family}/2.png`;
  let missingRequests = 0;
  let pinned = false;
  const goodForm = countRequests(page, `**/api/board-art/${pack.index.revision}/**/3.png?*`);
  const manifest = countRequests(page, `**/api/board-art/${pack.index.revision}/manifest.json?*`);
  const launches = countRequests(page, "**/api/launch?*");
  await page.route(`**/api/board-art/${pack.index.revision}/${missing}?*`, (route) => {
    pinned = manifest.count() === 1 && home.counts.assets === pack.index.files.length;
    missingRequests++;
    return route.fulfill({ status: 404 });
  });
  const ids = ["64", "65", "66", "67"];
  const payload = board({
    tickets: [
      ticket({ ticketId: "63", attempts: 9, stage: "review" }),
      ...ids.map((ticketId, i) => ticket({ ticketId, stage: "finalize", recommend: "STOP", attempts: i % 3 })),
    ],
  });
  await page.route("**/api/cw?*", (route) => route.fulfill({ json: cwResponse(payload) }));
  const paints = await page.evaluateHandle(() => {
    const state = { sprite: 0, fallback: 0 };
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    const ellipse = CanvasRenderingContext2D.prototype.ellipse;
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      if (this.canvas.classList?.contains("board-canvas") && source.width === 16) state.sprite++;
      return Reflect.apply(draw, this, [source, ...args]);
    };
    CanvasRenderingContext2D.prototype.ellipse = function (...args) {
      if (this.canvas.classList?.contains("board-canvas")) state.fallback++;
      return Reflect.apply(ellipse, this, args);
    };
    return state;
  });
  await until("controlled board publication", async () => (await boardPollState(page)).instanceId === "instance-a");
  await page.locator("#addtab").click();
  await page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  await until("mixed art and silhouette after the pinned form misses", async () => {
    const count = await paints.jsonValue();
    return missingRequests === 1 && count.sprite >= 4 && count.fallback > 0;
  });
  assert.ok(pinned);
  assert.ok(goodForm.count() >= 1);
  const pane = page.locator(".squad-board");
  const canvas = pane.locator("canvas");
  const row = pane.locator(".board-row").filter({ hasText: "Ticket 63" });
  await assertAccessible(page, "board-render-light-crowding");
  await c.shot("board-render-light-crowding");

  const roster = pane.locator("summary").filter({ hasText: "cockpit · 5 tickets" });
  await roster.focus();
  await page.keyboard.press("Enter");
  const member = pane.getByRole("button", { name: "cockpit · Ticket 63", exact: true });
  await member.focus();
  await page.keyboard.press("Enter");
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  assert.equal(await row.evaluate((el) => el.matches(":focus-visible")), true);
  assert.ok((await row.boundingBox()).height >= 24);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await assertAccessible(page, "board-render-dark-keyboard");
  await c.shot("board-render-dark-keyboard");

  await page.setViewportSize({ width: 390, height: 844 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  const scale = Math.min(box.width / 640, box.height / 360);
  const x = box.x + (box.width - 640 * scale) / 2 + 63 * scale;
  const y = box.y + (box.height - 360 * scale) / 2 + 139 * scale;
  await row.click();
  assert.equal(await row.getAttribute("aria-expanded"), "false");
  await canvas.scrollIntoViewIfNeeded();
  const adjusted = await canvas.boundingBox();
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: x + adjusted.x - box.x, y: y + adjusted.y - box.y, id: 1 }],
  });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await until(
    "touch reveals the missing-form ticket",
    async () => (await row.getAttribute("aria-expanded")) === "true",
  );
  assert.equal(launches.count(), 0);
  await assertAccessible(page, "board-render-phone-touch");
  await c.shot("board-render-phone-touch");
});

test("paint replay phases using the same scene and painter as the live board", async (t) => {
  const { c, pack } = await launchWithArt(t);
  const { page } = c;
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.locator("#addtab").click();
  await page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  const frames = await boardFrames();
  const cases = [
    ["walk", 12],
    ["flash", 13],
    ["hold", 17],
    ["reveal", 19],
    ["fold", 46],
    ["legend", 21],
    ["interaction", frames.push(interactionFrame()) - 1],
    ["impl-pulse", frames.push(overlappingWaitFrame()) - 1],
    ["distant-stop-pulse", frames.push((await import("../replay/board-frames.mjs")).distantStopFrame()) - 1],
    ["overlapping-stop-pulses", frames.push((await import("../replay/board-frames.mjs")).nearbyStopFrame()) - 1],
  ];
  const draw = await page.evaluateHandle(
    async ({ pngs }) => {
      const source = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
      const [
        { projectScene, sceneTarget },
        { paintBoardScene },
        { boardPalette },
        { boardPoint, boardViewport },
        { createBoardArt },
        { q },
      ] = await Promise.all(
        [
          "lib/board/scene.js",
          "features/board-scene.js",
          "features/board-layers.js",
          "lib/board/scene-geometry.js",
          "features/board-art.js",
          "core/api.js",
        ].map((path) => import(new URL(path, source).href)),
      );
      const images = await Promise.all(pngs.map((bytes) => createImageBitmap(new Blob([new Uint8Array(bytes)]))));
      const existing = document.querySelector(".board-canvas");
      const canvas = document.createElement("canvas");
      canvas.className = existing.className;
      canvas.setAttribute("aria-hidden", "true");
      existing.replaceWith(canvas);
      const { width, height } = canvas.getBoundingClientRect();
      const view = boardViewport(width, height, 2);
      canvas.width = Math.round(width * view.deviceScale);
      canvas.height = Math.round(height * view.deviceScale);
      const ctx = canvas.getContext("2d");
      const drawImage = ctx.drawImage;
      const painted = [];
      let scene, picked;
      canvas.addEventListener("click", (event) => {
        const point = boardPoint(view, event.offsetX, event.offsetY);
        picked = point && sceneTarget(scene, point.x, point.y)?.key;
      });
      const art = createBoardArt({ query: q });
      ctx.drawImage = function (image, ...args) {
        painted.push(args);
        Reflect.apply(drawImage, this, [image, ...args]);
      };
      return {
        load(placements) {
          art.demand(placements.map((placement) => ({ ...placement, from: 3, to: 3 })));
          art.setVisible(true);
        },
        decoded: (keys) => keys.map((key) => art.lookup(key, 3, 3)?.images[3]?.width),
        picked: () => picked,
        draw(data, multiplier = null, useLoaded = false) {
          const lookup = new Map(data.poses.map((pose) => [pose.key, pose]));
          const frame = { ...data, poses: { get: (key) => lookup.get(key), values: () => data.poses } };
          scene = projectScene(frame, {
            motion: true,
            art: useLoaded
              ? art.lookup
              : (key, from, to) => ({
                  multiplier: multiplier ?? (key.codePointAt(2) % 2 ? 0.75 : 1.25),
                  images: { [from]: images[from], [to]: images[to] },
                }),
          });
          const palette = boardPalette(canvas);
          painted.length = 0;
          paintBoardScene(ctx, scene, palette, view, canvas.width, canvas.height);
          return {
            pixels: canvas.toDataURL(),
            legends: scene.legends.length,
            bodies: scene.bodies.map((b) => b.kind),
            visibleWear: multiplier === null ? null : visibleWear(scene, palette.ink),
            stopPainted: useLoaded ? painted.slice(-4) : [],
            lastRings: useLoaded ? scene.bodies.slice(-4).map(({ ringTo }) => ringTo) : [],
            picks: useLoaded
              ? scene.bodies
                  .filter(({ ringTo }) => ringTo === "critical")
                  .map(({ key, rect }) => {
                    const offsets = Array.from({ length: rect.px - 3 }, (_, i) => i + 2);
                    let position = null;
                    offsets.some((dy) =>
                      offsets.some((dx) => {
                        const x = rect.x + dx;
                        const y = rect.y + dy;
                        if (
                          ![-1.5, 1.5].every((u) =>
                            [-1.5, 1.5].every((v) => sceneTarget(scene, x + u, y + v)?.key === key),
                          )
                        )
                          return false;
                        position = { x: view.x + x * view.scale, y: view.y + y * view.scale };
                        return true;
                      }),
                    );
                    return { key, position };
                  })
              : [],
          };
        },
        close() {
          art.dispose();
          for (const image of images) image.close();
        },
      };
      function visibleWear(scene, color) {
        const inkSample = document.createElement("canvas").getContext("2d");
        inkSample.fillStyle = color;
        inkSample.fillRect(0, 0, 1, 1);
        const ink = inkSample.getImageData(0, 0, 1, 1).data;
        return scene.bodies
          .flatMap((body) => body.pips)
          .filter(({ x, y, px }) => {
            const dx = Math.floor((view.x + (x + px / 2) * view.scale) * view.deviceScale);
            const dy = Math.floor((view.y + (y + px / 2) * view.scale) * view.deviceScale);
            return ctx.getImageData(dx, dy, 1, 1).data.every((channel, i) => channel === ink[i]);
          }).length;
      }
    },
    { pngs: [0, 1, 2, 3].map((form) => [...pack.assets.get(`a/${form}.png`)]) },
  );
  const sample = (i) => ({ ...frames[i], waitByKey: null, poses: frames[i].poses.values() });
  const first = await draw.evaluate((painter, data) => painter.draw(data), sample(12));
  for (const [name, i] of cases) {
    const frame = await draw.evaluate((painter, data) => painter.draw(data), sample(i));
    if (name === "impl-pulse" || name === "distant-stop-pulse") assert.equal(frame.bodies.at(-1), "pulse");
    if (name === "overlapping-stop-pulses") assert.deepEqual(frame.bodies.slice(-3), ["pulse", "pulse", null]);
    if (name === "fold") assert.ok(frame.bodies.includes("fold"));
    if (name === "legend") assert.ok(frame.legends > 0);
    else if (name === "walk") assert.ok(frame.bodies.includes("evolve"));
    await c.shot(`replay-${name}`);
  }
  assert.deepEqual(await draw.evaluate((painter, data) => painter.draw(data), sample(12)), first);
  await assertAccessible(page, "board-render-replay");
  const { frame } = createBoardStep({ now: () => 0 }).advance({
    requestOrdinal: 1,
    board: board({
      tickets: [0, 9].map((attempts, i) =>
        ticket({ ticketId: String(i + 1), status: "pending", stage: "harden", stageHighWater: "harden", attempts }),
      ),
    }),
  });
  const eggBand = { ...frame, waitByKey: null, poses: [] };
  for (const multiplier of [0.75, 1.25]) {
    const { visibleWear } = await draw.evaluate(
      (painter, { eggBand, multiplier }) => painter.draw(eggBand, multiplier),
      {
        eggBand,
        multiplier,
      },
    );
    assert.equal(visibleWear, 8, `visible bottom egg-band wear pips at ${multiplier}×`);
    await c.shot(`replay-egg-wear-${multiplier}`);
  }
  await assertAccessible(page, "board-render-egg-wear");
  const requests = ["a", "b"].map((family) =>
    countRequests(page, `**/api/board-art/${pack.index.revision}/${family}/3.png?*`),
  );
  const layouts = ["left", "right", "dense"].map((edge) => ({ edge, frame: mixedFinalizeFrame(edge) }));
  const placements = layouts.flatMap(({ frame }) => frame.placements);
  await draw.evaluate((painter, placements) => painter.load(placements), placements);
  const keys = placements.map(({ key }) => key);
  await until("all layout sprites decoded", async () =>
    (await draw.evaluate((painter, keys) => painter.decoded(keys), keys)).every((width) => width === 16),
  );
  for (const { edge, frame } of layouts) {
    const sampledBounds = new Set();
    for (const now of [0.06, 0.7, 1.3]) {
      const sample = edge === "dense" && now === 1.3 ? mixedFinalizeFrame(edge, { pulse: true }) : frame;
      const { stopPainted, lastRings, picks } = await draw.evaluate((painter, data) => painter.draw(data, null, true), {
        ...sample,
        waitByKey: null,
        poses: sample.poses.values(),
        now,
      });
      assert.equal(picks.length, 4);
      for (const { key, position } of picks) {
        assert.ok(position, `${key} has a winning canvas point at the ${edge} edge`);
        await page.locator(".board-canvas").click({ position });
        assert.equal(await draw.evaluate((painter) => painter.picked()), key);
      }
      assert.deepEqual(lastRings, Array(4).fill("critical"));
      assert.deepEqual(new Set(stopPainted.map(([, , px]) => px)), new Set([41, 68]));
      sampledBounds.add(JSON.stringify(stopPainted));
      if (now === 0.06) await c.shot(`replay-crowded-finalize-${edge}`);
      if (sample !== frame) await c.shot("replay-crowded-finalize-pulse");
    }
    assert.ok(sampledBounds.size > 1, "decoded family gait changes the painted bounds");
    await assertAccessible(page, `board-render-crowded-finalize-${edge}`);
  }
  assert.deepEqual(
    requests.map((counter) => counter.count()),
    [1, 1],
  );
  await draw.evaluate((painter) => painter.close());
});

test("keyboard backlog inspection exposes the exact waiting count and preserves the Open boundary", async (t) => {
  const c = await launchCockpit();
  t.after(() => c.close());
  const { page } = c;
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: "reduce" });
  const pending = ticket({ ticketId: "68", status: "pending", stage: "impl", attempts: 9 });
  let response = cwResponse(board({ tickets: [pending] }));
  await page.route("**/api/cw?*", (route) => route.fulfill({ json: response }));
  await page.clock.fastForward(5000);
  await until("pending publication", async () => (await boardPollState(page)).instanceId === "instance-a");
  const launches = countRequests(page, "**/api/launch?*");
  await page.keyboard.press("Control+Shift+O");
  const pane = page.locator(".squad-board");
  const row = pane.locator(".board-row").filter({ hasText: "Ticket 68" });
  await row.getByText("Waiting: Transit", { exact: true }).waitFor();
  response = cwResponse(board({ sequence: 2, tickets: [pending] }));
  await page.clock.fastForward(151000);
  const tally = pane.locator("summary").filter({ hasText: "Impl · 1 waiting" });
  await tally.waitFor();
  await tally.focus();
  await page.keyboard.press("Enter");
  const member = pane.getByRole("button", { name: "cockpit · Ticket 68", exact: true });
  await member.focus();
  await page.keyboard.press("Space");
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  assert.ok(await row.evaluate((el) => el.matches(":focus-visible")));
  assert.equal(await row.getByText("Attempts: 9", { exact: true }).count(), 1);
  assert.equal(launches.count(), 0);
  await assertAccessible(page, "board-render-backlog");
  await c.shot("board-render-backlog");
});
