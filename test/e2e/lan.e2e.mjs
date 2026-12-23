// LAN access from the desktop app, in one launch.
//
// Acceptance criteria:
//  - A fresh install serves nothing beyond this computer and shows no LAN line.
//  - It cannot be switched on without choosing an interface. Once saved, the Servers drawer says where.
//  - Copy URL gives an address that opens the cockpit elsewhere, with a token of its own and no Turn off.
//  - Turning it off, in the drawer or in the settings, stops the server and is saved.
//  - An address that goes away stops it, and the drawer says why.
//  - A page that may not choose the interface shows the saved one as text, and why.
//  - A saved interface that is gone stays chosen and listed as not present; nothing replaces it.
//  - A focused button of the line that goes away hands focus to Start server, or Edit server commands.

import assert from "node:assert/strict";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { injectInterfaces, LAN0, LAN0_LABEL, lanRow, openSettings, otherDevice, readConfig } from "./lan-kit.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const OFF = { enabled: false, interface: LAN0 };
const tokenOf = (/** @type {string} */ url) => new URL(url).searchParams.get("t");
const reachable = (/** @type {string} */ url) =>
  fetch(url).then(
    () => true,
    () => false,
  );

const focused = (/** @type {Cockpit} */ c) => c.page.evaluate(() => document.activeElement?.id);
/** How many places on the page show the URL's token as text. */
const shownTokens = (/** @type {import("playwright-core").Page} */ page, /** @type {string} */ url) =>
  page.getByText(tokenOf(url) ?? "?").count();

/** Turns LAN access on in the settings and waits for the drawer's line. */
async function turnOn(/** @type {Cockpit} */ c) {
  const settings = await openSettings(c);
  await settings.enabled.selectOption({ label: "On" });
  await until("a valid config", () => settings.save.isEnabled());
  await settings.save.click();
  await until("LAN access to be saved", () => readConfig(c).lan?.enabled === true);
  await settings.close.click();
  await lanRow(c.page).copy.waitFor();
}

async function copiedUrl(/** @type {Cockpit} */ c) {
  await c.app.evaluate(({ clipboard }) => clipboard.writeText(""));
  await lanRow(c.page).copy.click();
  const read = () => c.app.evaluate(({ clipboard }) => clipboard.readText());
  await until("the URL on the clipboard", async () => (await read()) !== "");
  return read();
}

test("LAN access: off at first, on by choice, off again from either place, and stopped when its address goes", async () => {
  const c = await launchCockpit({
    workspaceDirs: ["alpha"],
    servers: [{ id: "dev", label: "Dev", path: "", command: ["sleep", "1"] }],
  });
  try {
    await injectInterfaces(c, [LAN0]);
    const { row, text, copy, off } = lanRow(c.page);
    await c.page.locator("#servers > summary").click();
    const status = await c.page.evaluate(async () => {
      const response = await fetch(`/api/lan?t=${new URLSearchParams(location.search).get("t")}`);
      return response.json();
    });
    assert.deepEqual(status, { manage: true, state: "off" });
    assert.equal(await row.isVisible(), false);
    const tabs = await c.page.getByRole("tab").count();

    const settings = await openSettings(c);
    await settings.enabled.selectOption({ label: "On" });
    await until(
      "the missing interface to be explained",
      async () => (await settings.picker.getAttribute("aria-invalid")) === "true",
    );
    assert.equal(await settings.save.isDisabled(), true);
    await settings.picker.scrollIntoViewIfNeeded();
    await c.shot("lan-settings");
    await assertAccessible(c.page, "lan-settings");
    assert.deepEqual(await settings.picker.locator("option").allTextContents(), ["Choose an interface…", LAN0_LABEL]);
    await settings.picker.selectOption({ label: LAN0_LABEL });
    await until("a valid config", () => settings.save.isEnabled());
    await settings.save.click();
    await until("the config to be saved", () => readConfig(c).lan?.enabled === true);
    assert.deepEqual(readConfig(c).lan, { enabled: true, interface: LAN0 });
    await settings.close.click();
    await copy.waitFor();
    assert.match((await text.textContent()) ?? "", /^LAN server: http:\/\/127\.0\.0\.1:\d+ \(lan0\)$/);
    assert.equal(await c.page.locator("#servermessage + #lanstatus").count(), 1, "under the server message");
    assert.equal(await c.page.getByRole("tab").count(), tabs, "no tab, so no terminal");

    const url = await copiedUrl(c);
    await until("the copy to be confirmed", async () =>
      /URL copied\. It changes/.test((await text.textContent()) ?? ""),
    );
    await c.shot("servers-lan-on");
    await assertAccessible(c.page, "servers-lan-on");
    assert.notEqual(tokenOf(url), tokenOf(c.page.url()));
    assert.equal(await shownTokens(c.page, url), 0, "the token is only on the clipboard");

    const device = await otherDevice(c);
    await device.goto(url);
    await device.locator("#treelist .noderow").first().waitFor();
    await device.locator("#servers > summary").click();
    const seen = lanRow(device);
    await seen.text.waitFor();
    assert.equal(await seen.text.textContent(), `LAN server: http://${new URL(url).host} (lan0)`);
    assert.equal(await shownTokens(device, url), 0, "nor is it on the LAN page's screen");
    assert.deepEqual([await seen.off.isVisible(), await seen.copy.isVisible()], [false, false]);
    assert.ok(!(await device.content()).includes(tokenOf(c.page.url()) ?? "?"), "the desktop's token stays home");
    await c.shot("lan-page", device);
    await assertAccessible(device, "lan-page");

    await off.focus();
    await c.page.keyboard.press("Enter");
    await row.waitFor({ state: "hidden" });
    assert.equal(await focused(c), "servernew");
    assert.equal(await reachable(url), false);
    assert.deepEqual(readConfig(c).lan, OFF);

    await turnOn(c);
    const second = await copiedUrl(c);
    assert.notEqual(tokenOf(second), tokenOf(url), "a new token each time");
    assert.equal(await reachable(second), true);
    const again = await openSettings(c);
    await again.enabled.selectOption({ label: "Off" });
    await until("a valid config", () => again.save.isEnabled());
    await again.save.click();
    await until("off to be saved", () => readConfig(c).lan?.enabled !== true);
    await again.close.click();
    await row.waitFor({ state: "hidden" });
    assert.equal(await reachable(second), false);

    await turnOn(c);
    const third = await copiedUrl(c);
    await copy.focus();
    await injectInterfaces(c, []);
    const gone =
      "LAN access is off: lan0 no longer has the address 127.0.0.1. Choose an interface again in General settings.";
    await until("the reason it stopped", async () => (await text.textContent()) === gone);
    assert.equal(await reachable(third), false);
    assert.deepEqual([await copy.isVisible(), await off.isVisible()], [false, true]);
    assert.equal(await focused(c), "servernew", "Copy URL went away");
    await c.shot("servers-lan-failed");
    await assertAccessible(c.page, "servers-lan-failed");

    // The saved interface is gone and another one is there instead.
    await injectInterfaces(c, [{ name: "lan1", address: "127.0.0.2" }]);
    const stale = await openSettings(c);
    const absent = `${LAN0_LABEL} - not present`;
    assert.deepEqual(await stale.picker.locator("option").allTextContents(), [
      "Choose an interface…",
      "lan1 (127.0.0.2)",
      absent,
    ]);
    assert.equal(await stale.picker.locator("option:checked").textContent(), absent);
    assert.equal(await stale.save.isDisabled(), true);
    assert.deepEqual(readConfig(c).lan, { enabled: true, interface: LAN0 });
    await stale.picker.scrollIntoViewIfNeeded();
    await c.shot("lan-settings-gone");
    await assertAccessible(c.page, "lan-settings-gone");
    await stale.close.click();

    // With no server command to start, focus goes to the button that edits them.
    await c.page.route(
      (address) => address.pathname === "/api/servers",
      async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), servers: [] } });
      },
    );
    await c.page.reload(); // the drawer reads the server list when the page loads
    await until("Start server to be disabled", () => c.page.locator("#servernew").isDisabled());
    await off.focus();
    await c.page.keyboard.press("Enter");
    await row.waitFor({ state: "hidden" });
    assert.equal(await focused(c), "serverconfig", "Turn off went away");

    // A LAN page with shell access is sent no interface list.
    await c.page.route(
      (address) => address.pathname === "/api/config",
      async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), lanManage: false, lanInterfaces: [] } });
      },
    );
    const withheld = await openSettings(c);
    assert.equal(await withheld.picker.inputValue(), LAN0_LABEL);
    assert.equal(await withheld.picker.isEditable(), false);
    const words = (await withheld.dialog.textContent()) ?? "";
    const hint = await withheld.picker.evaluate(
      (input) => document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent,
    );
    assert.equal(hint, "LAN settings can only be changed from the desktop app or a loopback address");
    assert.ok(!/not present|No network interface/.test(words));
    await withheld.picker.scrollIntoViewIfNeeded();
    await c.shot("lan-settings-readonly");
    await assertAccessible(c.page, "lan-settings-readonly");
  } finally {
    await c.close();
  }
});
