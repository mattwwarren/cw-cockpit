// The app-drawn window buttons (public/features/desktop-chrome.js) reach the native window through
// two IPC channels: the page asks for an action, main tells the page the window's state. The page
// is untrusted input here: only our own window's page (ipc.mjs) may ask, and only for an action on
// this fixed list.

import { onFromPage } from "./ipc.mjs";

const ACTION_CHANNEL = "cockpit:window-action";
const STATE_CHANNEL = "cockpit:window-state";

/**
 * @param {{ipcMain: Pick<import("electron").IpcMain, "on">, win: import("electron").BrowserWindow, origin: string}} deps
 */
export function registerWindowControls({ ipcMain, win, origin }) {
  /** @type {Record<string, () => void>} */
  const actions = {
    minimize: () => win.minimize(),
    "toggle-maximize": () => (win.isMaximized() ? win.unmaximize() : win.maximize()),
    close: () => win.close(),
  };

  onFromPage({ ipcMain, win, origin }, ACTION_CHANNEL, (action) => {
    if (typeof action !== "string" || !Object.hasOwn(actions, action)) return;
    actions[action]?.();
  });

  const pushState = () => {
    if (!win.isDestroyed()) win.webContents.send(STATE_CHANNEL, { maximized: win.isMaximized() });
  };
  win.on("maximize", pushState);
  win.on("unmaximize", pushState);
  // Once per load: the page registers its listener while it loads, so this reaches it after a reload too.
  win.webContents.on("did-finish-load", pushState);
}
