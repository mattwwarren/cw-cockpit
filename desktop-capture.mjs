// Whether the page is recording a new key for a shortcut (public/features/config-editor/key-capture.js).
// While it is, main leaves every key to the page: before-input-event stands aside (main-actions.mjs) and the
// native menu's own accelerators are ignored (macOS registers the ones it shows).
//
// The page says when it starts and stops. As in desktop-power.mjs, the state goes with the page: a reload, a
// crash, a hang or a closed window ends it, so Ctrl+Q cannot stay switched off. Only a main-frame navigation
// to another document counts as "the page went away".

import { onFromPage } from "./ipc.mjs";

const CHANNEL = "cockpit:capture-active";

/**
 * @param {{ ipcMain: Pick<import("electron").IpcMain, "on">, win: import("electron").BrowserWindow, origin: string }} deps
 * @returns {{ readonly active: boolean }}
 */
export function registerKeyCapture({ ipcMain, win, origin }) {
  let active = false;
  /** @param {boolean} next */
  const set = (next) => {
    if (next === active) return;
    active = next;
    if (!win.isDestroyed()) win.webContents.setIgnoreMenuShortcuts(active);
  };
  onFromPage({ ipcMain, win, origin }, CHANNEL, (next) => {
    if (typeof next === "boolean") set(next);
  });
  const end = () => set(false);
  win.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) end();
  });
  win.webContents.on("render-process-gone", end);
  win.on("unresponsive", end);
  win.on("closed", end);
  return {
    get active() {
      return active;
    },
  };
}
