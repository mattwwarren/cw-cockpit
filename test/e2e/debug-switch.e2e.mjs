// The opt-in live-diagnosis switch: COCKPIT_REMOTE_DEBUG_PORT opens the window's Chrome DevTools
// Protocol on loopback, so a session can read metrics (CPU, DOM size) and take traces from a real
// running cockpit instead of asking the operator to record one.
//
// Acceptance criteria:
//  - With COCKPIT_REMOTE_DEBUG_PORT set, the protocol answers on 127.0.0.1:<port> and lists the
//    cockpit window as a page target, and does not answer on this machine's other addresses.
//  - Through it, the page's metrics (DOM node count, style recalcs) can be read.
//  - Each mounted terminal pane records the renderer it ended on (data-renderer on .phost).

import assert from "node:assert/strict";
import { networkInterfaces } from "node:os";
import { after, before, test } from "node:test";
import { pickPort } from "../../ports.mjs";
import { openShell } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @type {import("./flows.mjs").Cockpit} */
let c;
let port = 0;
before(async () => {
  port = await pickPort(0);
  c = await launchCockpit({ workspaceDirs: ["alpha"], env: { COCKPIT_REMOTE_DEBUG_PORT: String(port) } });
});
after(async () => {
  await c?.close();
});

test("the DevTools Protocol answers on loopback and lists the cockpit window", async () => {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pages = targets.filter((/** @type {{type: string}} */ t) => t.type === "page");
  assert.ok(
    pages.some((/** @type {{url: string}} */ t) => /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url)),
    `no cockpit page among ${JSON.stringify(targets.map((/** @type {{url: string}} */ t) => t.url))}`,
  );
});

test("the DevTools Protocol does not answer on this machine's other addresses", async (t) => {
  const outward = Object.values(networkInterfaces())
    .flat()
    .find((a) => a && a.family === "IPv4" && !a.internal);
  if (!outward) return t.skip("no non-loopback IPv4 address on this machine");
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

test("a mounted terminal pane says which renderer it ended on", async () => {
  await openShell(c, "alpha");
  const renderers = await c.page.evaluate(() =>
    [...document.querySelectorAll(".phost")]
      .filter((host) => host.querySelector(".xterm")) // mounted: xterm has opened into it
      .map((host) => host instanceof HTMLElement && host.dataset.renderer),
  );
  assert.ok(renderers.length > 0, "no mounted pane");
  for (const r of renderers) assert.match(String(r), /^(webgl|dom|dom-context-lost)$/);
});
