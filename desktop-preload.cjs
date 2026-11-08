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
  // cb({ maximized }) on every maximize/unmaximize and once when the page has loaded.
  onWindowState(cb) {
    ipcRenderer.on("cockpit:window-state", (_event, state) => cb({ maximized: state?.maximized === true }));
  },
});
