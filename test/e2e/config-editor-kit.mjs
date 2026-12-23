// Shared setup for the config editor e2e files: the launch, the two config files every test starts
// from, and the locators and waits the tests use. Not a test file itself.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */
/** @typedef {string | RegExp} Name */

export const LAUNCHERS = [
  { id: "sh", label: "Shell", command: ["sh"] },
  { id: "alt", label: "Alternate", command: ["sh", "-c", "true"] },
  { id: "login", label: "Login", command: null },
];
export const SERVERS = [{ id: "dev", label: "Dev", path: "", command: ["sleep", "1"] }];

/** @type {Cockpit | null} */
let current = null;
const cockpit = () => {
  if (!current) throw new Error("launch() first");
  return current;
};

/** Starts the app for one test file. @param {{ workspaceDirs?: string[] }} [options] */
export async function launch({ workspaceDirs } = {}) {
  current = await launchCockpit({ workspaceDirs, launchers: LAUNCHERS, servers: SERVERS });
  return current;
}

/** Before every test: close what a failed test left open, restore the window, rewrite both files. */
export async function reset() {
  const c = cockpit();
  await c.page.evaluate(() => {
    for (const d of document.querySelectorAll("dialog.ce")) if (d instanceof HTMLDialogElement) d.close();
  });
  await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1280, 800));
  await until("the window to be wide", async () => (await c.page.evaluate(() => window.innerWidth)) > 900);
  writeFileSync(configFile("config.json"), JSON.stringify({ root: c.root, default: "sh", launchers: LAUNCHERS }));
  writeFileSync(configFile("servers.json"), JSON.stringify({ root: c.root, servers: SERVERS }));
}

/** Matches the launcher config's load and save requests: one predicate, so `unroute` removes what `route` added. */
export const configApi = (/** @type {URL} */ url) => url.pathname === "/api/config";

export const configFile = (/** @type {string} */ name) => join(dirname(cockpit().root), name);
const read = (/** @type {string} */ name) => JSON.parse(readFileSync(configFile(name), "utf8"));
export const saved = () => read("config.json");
export const savedServers = () => read("servers.json");
export const savedIds = () => saved().launchers.map((/** @type {{ id: string }} */ l) => l.id);

export const dialog = () => cockpit().page.getByRole("dialog", { name: "Launchers" });
export const listbox = (/** @type {import("playwright-core").Locator} */ scope) => scope.getByRole("listbox");
export const option = (/** @type {Name} */ name, dlg = dialog()) => listbox(dlg).getByRole("option", { name });
export const field = (/** @type {string} */ label) => dialog().getByLabel(label, { exact: true });
export const button = (/** @type {string} */ name) => dialog().getByRole("button", { name, exact: true });
export const names = () => listbox(dialog()).getByRole("option").locator(".ce-item-name").allTextContents();
export const focusedText = () => cockpit().page.evaluate(() => document.activeElement?.textContent ?? "");
export const focusedId = () => cockpit().page.evaluate(() => document.activeElement?.id);
export const textOf = async (/** @type {import("playwright-core").Locator} */ locator) =>
  (await locator.textContent()) ?? "";

/** Waits until the editor has validated what is on screen, then reports whether Save is enabled. */
export async function saveEnabled(dlg = dialog(), name = "Save") {
  await until("validation to settle", () =>
    dlg.evaluate((d) => {
      const state = d.querySelector(".ce-status")?.getAttribute("data-validity");
      return state !== "checking" && state !== "pending";
    }),
  );
  return dlg.getByRole("button", { name, exact: true }).isEnabled();
}

/** Opens the launcher editor from the gear and waits until it has loaded and validated. */
export async function openEditor() {
  await cockpit().page.locator("#treeconfig").click();
  await dialog().waitFor();
  await listbox(dialog()).waitFor();
  await saveEnabled();
}

/** Opens General > Keyboard shortcuts in an editor that is open. */
export async function openShortcuts(dlg = dialog()) {
  await option(/General/, dlg).click();
  const summary = dlg.locator("summary", { hasText: "Keyboard shortcuts" });
  if (await summary.evaluate((s) => !s.closest("details")?.open)) await summary.click();
}
/** One shortcut's row there, by id, and the button that shows its keys and records new ones. */
export const shortcutRow = (/** @type {string} */ id, dlg = dialog()) => dlg.locator(`.ce-key[data-id="${id}"]`);
export const captureButton = (/** @type {string} */ id, dlg = dialog()) =>
  shortcutRow(id, dlg).locator(".ce-key-capture");

/** Opens the shortcuts section on a config file holding these keybindings. */
export async function openWith(/** @type {unknown} */ keybindings) {
  const config = { root: cockpit().root, default: "sh", launchers: LAUNCHERS, keybindings };
  writeFileSync(configFile("config.json"), JSON.stringify(config));
  await openEditor();
  await openShortcuts();
}
/** Starts recording on a row with the keyboard, and waits until the main process knows too. */
export async function record(/** @type {string} */ id) {
  await captureButton(id).focus();
  await cockpit().page.keyboard.press("Enter");
  await until("the recording to start", async () => (await textOf(captureButton(id))) === "Press a key…");
  await cockpit().page.evaluate(() => 0); // a round trip: main has the message sent before it
}
export const shows = (/** @type {string} */ id, /** @type {string} */ keys) =>
  until(`${id} to show ${keys}`, async () => (await textOf(captureButton(id))) === keys);
