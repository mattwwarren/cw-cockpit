// A page of a server started by hand on a LAN address, without COCKPIT_ALLOW_LAN_LAUNCH=1.
//
// Acceptance criterion: opening a Claude session there says that attaching is off and which variable
// turns it on, offers no button that cannot help, and opens no connection.

import assert from "node:assert/strict";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { navigationAgents } from "./board-navigation-kit.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { otherDevice } from "./lan-kit.mjs";

test("a Claude session on a LAN page without the opt-in names the variable and never connects", async () => {
  const c = await launchCockpit();
  try {
    const url = await c.startLanCompanion();
    const page = await otherDevice(c);
    /** @type {string[]} */
    const sockets = [];
    page.on("websocket", (socket) => void sockets.push(new URL(socket.url()).pathname));
    await page.route("**/api/agents*", (route) => route.fulfill({ json: navigationAgents("11111111") }));
    await page.goto(url);
    await until("the server's answer on attaching", () =>
      page.evaluate(async () => {
        const base = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
        const { state } = await import(new URL("core/state.js", base).href);
        return state.restored && state.launchInfo.claudeAttach === false;
      }),
    );
    const row = page.locator("#list .row[data-attach='11111111']");
    if (!(await row.isVisible())) await page.locator("#cockpit > summary").click();
    await row.click();
    const banner = page.locator(".pane .banner.show");
    await banner.waitFor();
    assert.equal(
      await banner.textContent(),
      "Attaching to Claude is off on this LAN server. Set COCKPIT_ALLOW_LAN_LAUNCH=1 on the server to enable it.",
    );
    assert.equal(await banner.isDisabled(), true);
    await c.shot("lan-claude-off", page);
    await assertAccessible(page, "lan-claude-off");
    assert.deepEqual(sockets, []);
  } finally {
    await c.close();
  }
});
