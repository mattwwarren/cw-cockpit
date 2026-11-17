// Running servers come back after a restart, and a running server is never started twice
// (UX-CONVENTIONS.md "Servers drawer").
//
// Acceptance criteria:
//  - After the app restarts (the page reloads; the tmux server keeps running), every server command
//    that is still running has its view in the Servers drawer again, even when its view was never
//    saved (lost storage, or a view closed before the restart).
//  - Choosing a running server in Start server shows the running session instead of starting a
//    second copy (servers such as `cw dev-queue serve` hold a lock, so a copy would die at once).
//    The picker says which servers are running, and the drawer says it showed the running one.

import assert from "node:assert/strict";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const SERVERS = [{ id: "one", label: "Server one", path: "", command: ["sh"] }];

/** Names of the live server sessions the cockpit's tmux holds. */
const runningServers = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(async () => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
    const { getJson } = await import(new URL("core/api.js", base).href);
    const { terminals } = await getJson("/api/terminals");
    return terminals
      .filter((/** @type {any} */ t) => t.purpose === "server" && !t.exited)
      .map((/** @type {any} */ t) => t.name);
  });

const serverTabs = (/** @type {Cockpit} */ c) => c.page.locator('#servertabs [role="tab"]');

test("running servers reattach after a restart, and starting a running server shows it", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"], servers: SERVERS });
  try {
    await c.page.locator("#servers summary").click();
    await c.page.locator("#servernew").selectOption("one");
    await serverTabs(c).first().waitFor();
    const [name] = await runningServers(c);
    assert.ok(name, "the server is running");

    // A restart that lost the saved views: the running server still comes back.
    await c.page.evaluate(() => {
      localStorage.removeItem("cockpit.servers");
      localStorage.removeItem("cockpit.servers.active");
    });
    await c.page.reload();
    await until("the running server's view to come back", async () => (await serverTabs(c).count()) === 1);
    assert.match((await serverTabs(c).first().textContent()) ?? "", /Server one/);
    await c.shot("reattached-after-restart");

    // Close the view (the command keeps running): the picker says it is running...
    await c.page.getByRole("button", { name: "Close server view Server one" }).click();
    await until("the view to close", async () => (await serverTabs(c).count()) === 0);
    const option = c.page.locator('#servernew option[value="one"]');
    await until("the picker to mark the server as running", async () =>
      /running: show it/.test((await option.textContent()) ?? ""),
    );
    assert.equal(await option.isDisabled(), false, "a running server stays choosable");
    await c.shot("picker-running");
    await assertAccessible(c.page, "servers-running-picker", { within: "#servers" });

    // ...and choosing it shows that session again instead of starting a second copy.
    await c.page.locator("#servernew").selectOption("one");
    await until("the running server to be shown again", async () => (await serverTabs(c).count()) === 1);
    assert.deepEqual(await runningServers(c), [name], "no second copy was started");
    assert.match(
      (await c.page.locator("#servermessage").textContent()) ?? "",
      /already running; showing it/,
      "the drawer says it showed the running server",
    );
    await c.shot("shown-not-restarted");
  } finally {
    await c.close();
  }
});
