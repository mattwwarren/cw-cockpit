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
  // The pulse is off under reduced motion; pin the preference so the host's setting cannot decide.
  await c.page.emulateMedia({ reducedMotion: "no-preference" });
  cdp = await c.page.context().newCDPSession(c.page);
  await cdp.send("Performance.enable");
  // The tree collapsed gives the closed rail the layout where the unfixed pulse was measured at
  // ~60 recalcs/s in this window (~18/s with the tree open, too close to the bound below).
  await c.page.locator("#treecollapse").click();
  await setRail(true);
  await until("the rail to show a working dot", async () => (await c.page.locator("#list .dot.working").count()) > 0);
});
after(async () => {
  await c?.close();
});

/** Opens or closes the Cockpit rail, whatever state an earlier test left it in. */
async function setRail(/** @type {boolean} */ open) {
  const isOpen = () => c.page.locator("#cockpit").evaluate((d) => d instanceof HTMLDetailsElement && d.open);
  if ((await isOpen()) !== open) await c.page.locator("#cockpit summary").click();
  assert.equal(await isOpen(), open, `the rail did not ${open ? "open" : "close"}`);
}

/** Running CSS animations on the rail's working dots. */
const pulsing = () =>
  c.page.evaluate(
    () =>
      document
        .getAnimations()
        .filter((a) => a.effect instanceof KeyframeEffect && a.effect.target?.matches?.("#list .dot.working")).length,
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
  await setRail(true);
  await until("the working dots to pulse", async () => (await pulsing()) > 0, 3000);
});

test("a closed rail stops the pulse and the page stops restyling every frame", async () => {
  await setRail(false);
  await until("the hidden dots to stop animating", async () => (await pulsing()) === 0, 3000);
  await sleep(500); // let the close transition settle before measuring
  const rate = await recalcRate();
  // Without the fix this window measured ~60/s here; with it, about 1/s.
  assert.ok(rate < 15, `style recalcs per second with the rail closed: ${rate.toFixed(1)}`);
  await c.shot("rail-closed");
});

test("reopening the rail brings the pulse back", async () => {
  await setRail(false);
  await setRail(true);
  await until("the working dots to pulse again", async () => (await pulsing()) > 0, 3000);
  await c.shot("rail-reopened");
});
