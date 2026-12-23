// Shared steps of the LAN access e2e files. Not a test file itself.
import { readFileSync } from "node:fs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */
/** @typedef {import("playwright-core").Page} Page */

/** A "network interface" that is really loopback: the LAN server runs without a network. */
export const LAN0 = { name: "lan0", address: "127.0.0.1" };
export const LAN0_LABEL = "lan0 (127.0.0.1)";

/** What the app sees as this computer's network interfaces from now on. @param {Cockpit} c @param {{ name: string, address: string }[]} list */
export const injectInterfaces = (c, list) =>
  c.app.evaluate((_electron, entries) => {
    const found = Object.fromEntries(
      entries.map(({ name, address }) => [name, [{ address, family: "IPv4", internal: false }]]),
    );
    Reflect.set(process.getBuiltinModule("node:os"), "networkInterfaces", () => found);
    process.getBuiltinModule("node:module").syncBuiltinESMExports();
  }, list);

export const readConfig = (/** @type {Cockpit} */ c) => JSON.parse(readFileSync(c.configPath, "utf8"));

/** The Servers drawer's LAN line. @param {Page} page */
export const lanRow = (page) => ({
  row: page.locator("#lanstatus"),
  text: page.locator("#lanstatus-text"),
  copy: page.getByRole("button", { name: "Copy URL", exact: true }),
  off: page.locator("#lanstatus").getByRole("button", { name: "Turn off", exact: true }),
});

/** Opens the launcher editor on General. @param {Cockpit} c */
export async function openSettings(c) {
  await c.page.locator("#treeconfig").click();
  const dialog = c.page.getByRole("dialog", { name: "Launchers" });
  await dialog.locator(".ce-item-name", { hasText: "General" }).first().click();
  return {
    dialog,
    enabled: dialog.getByLabel("LAN access", { exact: true }),
    picker: dialog.getByLabel("Network interface", { exact: true }),
    save: dialog.getByRole("button", { name: "Save", exact: true }),
    close: dialog.getByRole("button", { name: "Close", exact: true }),
  };
}

/** A second window with storage of its own, as another device on the network. @param {Cockpit} c @returns {Promise<Page>} */
export async function otherDevice(c) {
  const ready = c.app.waitForEvent("window");
  await c.app.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 1000,
      height: 800,
      webPreferences: { contextIsolation: true, partition: "lan-device" },
    });
    await window.loadURL("about:blank");
  });
  return ready;
}
