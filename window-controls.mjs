// The app-drawn window buttons (public/features/desktop-chrome.js) reach the native window through
// two IPC channels: the page asks for an action, main tells the page the window's state. The page
// is untrusted input here: only our own window's webContents may ask, and only for an action on
// this fixed list.

const ACTION_CHANNEL = "cockpit:window-action";
const STATE_CHANNEL = "cockpit:window-state";

/**
 * @param {{ipcMain: import("electron").IpcMain, win: import("electron").BrowserWindow}} deps
 */
export function registerWindowControls({ ipcMain, win }) {
  /** @type {Record<string, () => void>} */
  const actions = {
    minimize: () => win.minimize(),
    "toggle-maximize": () => (win.isMaximized() ? win.unmaximize() : win.maximize()),
    close: () => win.close(),
  };

  ipcMain.on(ACTION_CHANNEL, (event, action) => {
    if (event.sender !== win.webContents || typeof action !== "string" || !Object.hasOwn(actions, action)) return;
    if (!win.isDestroyed()) actions[action]?.();
  });

  const pushState = () => {
    if (!win.isDestroyed()) win.webContents.send(STATE_CHANNEL, { maximized: win.isMaximized() });
  };
  win.on("maximize", pushState);
  win.on("unmaximize", pushState);
  // Once per load: the page registers its listener while it loads, so this reaches it after a reload too.
  win.webContents.on("did-finish-load", pushState);
}
