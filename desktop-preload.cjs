const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("CockpitDesktopMenu", {
  popup(menu, x, y) {
    ipcRenderer.send("cockpit:menu-popup", menu, x, y);
  },
});
