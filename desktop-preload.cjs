const { contextBridge, ipcRenderer } = require("electron");

// The page's only way to reach the main process. Main validates the sender and every argument.
contextBridge.exposeInMainWorld("CockpitDesktop", {
  popupMenu(menu, x, y) {
    ipcRenderer.send("cockpit:menu-popup", menu, x, y);
  },
  appAction(id) {
    ipcRenderer.send("cockpit:app-action", id);
  },
  windowAction(action) {
    ipcRenderer.send("cockpit:window-action", action);
  },
  // The window is about to close (quit, restart, Close): reply(id, state) once the page knows whether it
  // holds unsaved work. See exit-guard.mjs for the states.
  onCloseRequest(cb) {
    ipcRenderer.on("cockpit:close-request", (_event, id) => cb(id));
  },
  closeReply(id, state) {
    ipcRenderer.send("cockpit:close-reply", id, state);
  },
  // The configured theme ("system" | "light" | "dark"): main sets nativeTheme to match.
  setTheme(theme) {
    ipcRenderer.send("cockpit:theme", theme);
  },
  // Whether the page wants the computer kept awake (power.keepAwake): main holds the power-save blocker.
  setKeepAwake(hold) {
    ipcRenderer.send("cockpit:keep-awake", hold);
  },
  // Whether the shortcut editor is recording a key: main then leaves its own shortcuts to the page.
  setCaptureActive(active) {
    ipcRenderer.send("cockpit:capture-active", active);
  },
  // cb({ maximized }) on every maximize/unmaximize and once when the page has loaded.
  onWindowState(cb) {
    ipcRenderer.on("cockpit:window-state", (_event, state) => cb({ maximized: state?.maximized === true }));
  },
});
