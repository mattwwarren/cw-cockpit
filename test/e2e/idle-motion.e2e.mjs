// A hidden working dot must not cost CPU. The "working" pulse on a status dot runs on the main
// thread when Chromium cannot hand it to the compositor, and a dot inside a closed <details> is
// never compositable. Every frame then restyles the whole document, so with a large DOM (dozens of
// terminal panes) a collapsed Cockpit rail pinned a renderer core while the window showed nothing
// moving (captured in a DevTools trace, 2026-11-16).
//
// Acceptance criteria:
//  - With the Cockpit rail open, working dots pulse (the animation runs).
//  - With the rail closed, no working dot animates, and the page settles to a low style-recalc
//    rate instead of one recalc per frame.
//  - Reopening the rail brings the pulse back.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sleep, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @type {import("./flows.mjs").Cockpit} */
let c;
/** @type {import("playwright-core").CDPSession} */
let cdp;
before(async () => {
  c = await launchCockpit({ cwFixtures: true });
  cdp = await c.page.context().newCDPSession(c.page);
  await cdp.send("Performance.enable");
  await c.page.locator("#cockpit summary").click();
  await until("the rail to show a working dot", async () => (await c.page.locator("#list .dot.working").count()) > 0);
});
after(async () => {
  await c?.close();
});

/** Running CSS animations on working dots. */
const pulsing = () =>
  c.page.evaluate(
    () =>
      document
        .getAnimations()
        .filter((a) => a.effect instanceof KeyframeEffect && a.effect.target?.classList.contains("working")).length,
  );

/** Style recalculations per second over `ms`. */
async function recalcRate(ms = 3000) {
  const read = async () =>
    (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "RecalcStyleCount")?.value ?? 0;
  const start = await read();
  await sleep(ms);
  return ((await read()) - start) / (ms / 1000);
}

test("an open rail pulses its working dots", async () => {
  assert.ok((await pulsing()) > 0, "no working dot animates while the rail is open");
});

test("a closed rail stops the pulse and the page stops restyling every frame", async () => {
  await c.page.locator("#cockpit summary").click();
  assert.equal(await c.page.locator("#cockpit").evaluate((d) => d instanceof HTMLDetailsElement && d.open), false);
  await until("the hidden dots to stop animating", async () => (await pulsing()) === 0, 3000);
  await sleep(500); // let the close transition settle before measuring
  const rate = await recalcRate();
  // Ticking on the main thread measured ~60/s here; an idle page is a few per second.
  assert.ok(rate < 15, `style recalcs per second with the rail closed: ${rate.toFixed(1)}`);
  await c.shot("rail-closed");
});

test("reopening the rail brings the pulse back", async () => {
  await c.page.locator("#cockpit summary").click();
  await until("the working dots to pulse again", async () => (await pulsing()) > 0, 3000);
  await c.shot("rail-reopened");
});
