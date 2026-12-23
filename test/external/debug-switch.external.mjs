// External tier: what Chromium's DevTools Protocol does once COCKPIT_REMOTE_DEBUG_PORT opens it. The
// loopback address switch in main.mjs restates Chromium's own default, and README "Live diagnosis"
// relies on both the address behaviour and the metrics. The gate keeps the loopback and renderer
// checks in test/e2e/debug-switch.e2e.mjs.
import assert from "node:assert/strict";
import { networkInterfaces } from "node:os";
import { after, before, test } from "node:test";
import { pickPort } from "../../ports.mjs";
import { launchCockpit } from "../e2e/harness.mjs";

/** @type {import("../e2e/flows.mjs").Cockpit} */
let c;
let port = 0;
before(async () => {
  port = await pickPort(0);
  c = await launchCockpit({ workspaceDirs: ["alpha"], env: { COCKPIT_REMOTE_DEBUG_PORT: String(port) } });
});
after(async () => {
  await c?.close();
});

test("the DevTools Protocol does not answer on this machine's other addresses", async (t) => {
  const outward = Object.values(networkInterfaces())
    .flat()
    .find((a) => a && a.family === "IPv4" && !a.internal);
  if (!outward) return t.skip("no non-loopback IPv4 address on this machine");
  // Without this, a port nothing listens on would pass the rejection below.
  const local = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) });
  assert.equal(local.status, 200, "the debug port does not answer on loopback");
  await assert.rejects(
    fetch(`http://${outward.address}:${port}/json/version`, { signal: AbortSignal.timeout(3000) }),
    `the debug port answered on ${outward.address}`,
  );
});

test("performance metrics are readable over the protocol", async () => {
  const cdp = await c.page.context().newCDPSession(c.page);
  await cdp.send("Performance.enable");
  const names = (await cdp.send("Performance.getMetrics")).metrics.map((m) => m.name);
  for (const name of ["Nodes", "RecalcStyleCount", "TaskDuration"]) assert.ok(names.includes(name), name);
});
