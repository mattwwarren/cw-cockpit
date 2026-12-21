// Keeps the computer awake for the desktop window. The page (public/features/keep-awake.js) decides
// and sends true or false; main holds one Electron power-save blocker while it is true.
// "prevent-display-sleep" keeps the screen on as well as the machine, which is what an open board
// did before: a "while-working" cockpit is a board you are watching.
//
// The page owns the decision, so when the page goes away (reload, crash, window closed) the hold
// goes with it; a reloaded page asks again once it knows the setting. Only a main-frame navigation to
// another document counts as "the page went away": `did-start-loading` also fires for the preview
// pane's iframe and for same-document navigations, which would drop a hold the page still believes in.
// The page also re-sends a true decision on every agents poll, so a lost hold heals itself.

import { onFromPage } from "./ipc.mjs";

const CHANNEL = "cockpit:keep-awake";

/**
 * @param {{ powerSaveBlocker: Pick<import("electron").PowerSaveBlocker, "start" | "stop"> }} deps
 */
export function createKeepAwake({ powerSaveBlocker }) {
  /** @type {number | null} */
  let id = null;
  return {
    /** @param {boolean} hold */
    set(hold) {
      if (hold && id === null) id = powerSaveBlocker.start("prevent-display-sleep");
      else if (!hold && id !== null) {
        powerSaveBlocker.stop(id);
        id = null;
      }
    },
    get held() {
      return id !== null;
    },
  };
}

/**
 * @param {{ ipcMain: Pick<import("electron").IpcMain, "on">, win: import("electron").BrowserWindow, origin: string,
 *   powerSaveBlocker: Pick<import("electron").PowerSaveBlocker, "start" | "stop"> }} deps
 */
export function registerDesktopPower({ ipcMain, win, origin, powerSaveBlocker }) {
  const keepAwake = createKeepAwake({ powerSaveBlocker });
  onFromPage({ ipcMain, win, origin }, CHANNEL, (hold) => {
    if (typeof hold === "boolean") keepAwake.set(hold);
  });
  const release = () => keepAwake.set(false);
  win.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) release();
  });
  win.webContents.on("render-process-gone", release);
  win.on("closed", release);
  return keepAwake;
}
