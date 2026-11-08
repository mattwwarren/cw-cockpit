// Desktop shell: runs the cockpit server in-process on loopback and shows it in
// a native window (no browser tab). Same code runs on Linux and macOS.
//
//   pnpm desktop
//
// The phone/LAN server is separate (COCKPIT_HOST=<lan-ip> node server.mjs); this
// window always talks to its own loopback server (on a stable port; see ports.mjs).

import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } from "electron";
import { desktopMenu } from "./desktop-menu.mjs";
import { parsePreferredPort, pickPort } from "./ports.mjs";

// Not a top-level await: Electron holds 'ready' until an ESM entry finishes evaluating, so
// awaiting whenReady() at the top level never resolves.
async function main() {
  // Tests point Electron's storage (layout, cookies, caches) at a temp dir so they never read or
  // clobber the operator's. Must run before 'ready': the path is fixed once the app is ready.
  if (process.env.COCKPIT_USER_DATA) app.setPath("userData", process.env.COCKPIT_USER_DATA);
  await app.whenReady();

  // A stable port keeps the window's origin, and so its saved pane layout, across launches
  // (see ports.mjs). COCKPIT_DESKTOP_PORT overrides it; a taken port falls back to any free one.
  const preferred = parsePreferredPort(process.env.COCKPIT_DESKTOP_PORT);
  if (preferred.warning) console.warn(preferred.warning);
  const port = await pickPort(preferred.port);
  const token = randomBytes(16).toString("hex");
  process.env.PORT = String(port);
  process.env.COCKPIT_HOST = "127.0.0.1";
  process.env.COCKPIT_TOKEN = token;
  await import("./server.mjs"); // reads the env above at import time

  const origin = `http://127.0.0.1:${port}`;
  const titleBarOverlayOptions = () => ({
    color: nativeTheme.shouldUseDarkColors ? "#19191d" : "#e4e4e1",
    symbolColor: nativeTheme.shouldUseDarkColors ? "#e8e8ec" : "#1b1b1d",
    height: 32,
  });
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 520,
    minHeight: 400,
    title: "cw cockpit",
    titleBarStyle: "hidden",
    titleBarOverlay: process.platform === "darwin" ? true : titleBarOverlayOptions(),
    autoHideMenuBar: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: fileURLToPath(new URL("./desktop-preload.cjs", import.meta.url)),
    },
  });
  if (process.platform !== "darwin") nativeTheme.on("updated", () => win.setTitleBarOverlay(titleBarOverlayOptions()));
  app.setName("cw cockpit");
  const menuTemplate = desktopMenu({
    action: (name) => {
      if (win.isDestroyed()) return;
      void win.webContents
        .executeJavaScript(
          `window.dispatchEvent(new CustomEvent("cockpit:desktop-action", { detail: ${JSON.stringify(name)} }))`,
          true,
        )
        .catch((err) => console.error("Desktop action failed:", err));
    },
    shortcuts: () => {
      void dialog.showMessageBox(win, {
        type: "info",
        title: "Keyboard shortcuts",
        message: "Desktop shortcuts",
        detail:
          "All shortcuts appear beside their menu actions.\n\nOn Linux/Windows:\nCtrl+Q — Quit\nCtrl+Shift+T — New tab\nCtrl+Shift+W — Detach tab\nCtrl+Shift+C / V — Copy / paste\nCtrl+PageUp / PageDown — Switch tabs\nCtrl+Shift+J — Toggle servers\n\nCtrl+C (interrupt), Ctrl+Z (suspend), and Ctrl+R (history search) remain terminal input. Closing views or quitting does not stop tmux sessions.\n\nOn macOS, use the Command shortcuts shown in the menu.",
      });
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));
  ipcMain.on("cockpit:menu-popup", (event, name, x, y) => {
    if (event.sender !== win.webContents || typeof name !== "string") return;
    const template =
      name === "all" ? menuTemplate : menuTemplate.find((item) => item.label?.replaceAll("&", "") === name)?.submenu;
    if (!Array.isArray(template)) return;
    const menu = Menu.buildFromTemplate(template);
    menu.popup({
      window: win,
      x: typeof x === "number" && Number.isFinite(x) ? Math.round(x) : 0,
      y: typeof y === "number" && Number.isFinite(y) ? Math.round(y) : 0,
    });
  });

  // The window may only ever show our own origin; anything else opens in the
  // system browser (never inside a window that can reach the PTY socket).
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(origin)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  const desktopMenus = process.platform === "darwin" ? "" : "&desktopMenus=1";
  await win.loadURL(`${origin}/?t=${token}${desktopMenus}`);
  if (process.platform !== "darwin") win.setMenuBarVisibility(false);

  if (process.env.COCKPIT_SMOKE === "1") {
    await new Promise((r) => setTimeout(r, 11000)); // let the agents poll and the first cw refresh render
    if (process.env.COCKPIT_SMOKE_JS) {
      await win.webContents.executeJavaScript(process.env.COCKPIT_SMOKE_JS); // e.g. expand a node, open the menu
      await new Promise((r) => setTimeout(r, 1500));
    }
    const title = await win.webContents.executeJavaScript("document.title");
    const rows = await win.webContents.executeJavaScript("document.querySelectorAll('.row').length");
    const clients = await win.webContents.executeJavaScript("document.querySelectorAll('.client').length");
    const tabCount = await win.webContents.executeJavaScript("document.querySelectorAll('.tab').length");
    const termRows = await win.webContents.executeJavaScript("document.querySelectorAll('.rowwrap').length");
    const treeRows = await win.webContents.executeJavaScript("document.querySelectorAll('.noderow').length");
    const cwStatus = await win.webContents.executeJavaScript("document.getElementById('cwstatus').textContent");
    const hasTerm = await win.webContents.executeJavaScript("typeof Terminal + '/' + typeof WebglAddon");
    console.log(
      `SMOKE title=${title} rows=${rows} clients=${clients} tree=${treeRows} tabs=${tabCount} terminals=${termRows} cw=[${cwStatus}] xterm/webgl=${hasTerm} electron=${process.versions.electron}`,
    );
    if (process.env.COCKPIT_SHOT)
      writeFileSync(process.env.COCKPIT_SHOT, (await win.webContents.capturePage()).toPNG());
    app.quit();
  }
}

main().catch((err) => {
  console.error(err);
  app.exit(1);
});

app.on("window-all-closed", () => app.quit());
