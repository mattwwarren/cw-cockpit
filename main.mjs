// Desktop shell: runs the cockpit server in-process on loopback and shows it in
// a native window (no browser tab). Same code runs on Linux and macOS.
//
//   pnpm desktop
//
// This window always talks to its own loopback server (on a stable port; see ports.mjs). With LAN access
// turned on in the settings the same process also serves the network, on a second listener with a token of
// its own (lan-server.mjs). A server started by hand (COCKPIT_HOST=<lan-ip> node server.mjs) is separate.

import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, powerSaveBlocker, shell } from "electron";
import { registerKeyCapture } from "./desktop-capture.mjs";
import { desktopMenu } from "./desktop-menu.mjs";
import { registerDesktopPower } from "./desktop-power.mjs";
import { registerDesktopTheme } from "./desktop-theme.mjs";
import { createExitGuard } from "./exit-guard.mjs";
import { isOwnOrigin, isWebUrl, onFromPage } from "./ipc.mjs";
import { readLiveShortcuts, startupKeybindings } from "./keybindings-config.mjs";
import { createMainActions } from "./main-actions.mjs";
import { DEFAULT_LAN_PORT, parseDebugPort, parsePreferredPort, pickPort } from "./ports.mjs";
import { DESKTOP_ACTION_EVENT } from "./public/lib/events.js";
import { registerWindowControls } from "./window-controls.mjs";

const ICON = fileURLToPath(new URL("./assets/icon.png", import.meta.url));

// Not a top-level await: Electron holds 'ready' until an ESM entry finishes evaluating, so
// awaiting whenReady() at the top level never resolves.
async function main() {
  // Tests point Electron's storage (layout, cookies, caches) at a temp dir so they never read or
  // clobber the operator's. Must run before 'ready': the path is fixed once the app is ready.
  if (process.env.COCKPIT_USER_DATA) app.setPath("userData", process.env.COCKPIT_USER_DATA);
  // Opt-in live diagnosis: the DevTools Protocol on loopback, so a session can read metrics and
  // take traces from the operator's real window. Anyone on this machine who can reach the port
  // can drive the window (and its terminals), so it is never on by default. Must precede 'ready'.
  const debug = parseDebugPort(process.env.COCKPIT_REMOTE_DEBUG_PORT);
  // Only this process asked for it: terminals, tmux and a cockpit started from a pane inherit
  // process.env, and must not reach for the same port.
  delete process.env.COCKPIT_REMOTE_DEBUG_PORT;
  if (debug.warning) console.warn(debug.warning);
  if (debug.port !== null) {
    // Chromium binds the port on 127.0.0.1 (checked with ss in the e2e window); the address
    // switch states that intent explicitly rather than relying on the default.
    app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
    app.commandLine.appendSwitch("remote-debugging-port", String(debug.port));
    // Requested, not confirmed: Chromium binds later and only logs if the port is taken.
    console.warn(`cw-cockpit: DevTools Protocol requested on 127.0.0.1:${debug.port} (COCKPIT_REMOTE_DEBUG_PORT)`);
  }
  await app.whenReady();
  // Started from a terminal the Dock would otherwise show Electron's own icon; the installed
  // launcher (launcher-install.mjs) carries ours already.
  app.dock?.setIcon(ICON);

  // A stable port keeps the window's origin, and so its saved pane layout, across launches
  // (see ports.mjs). COCKPIT_DESKTOP_PORT overrides it (0: any free port, as tests use); a taken
  // port falls back to any free one.
  const preferred = parsePreferredPort(process.env.COCKPIT_DESKTOP_PORT);
  if (preferred.warning) console.warn(preferred.warning);
  const port = await pickPort(preferred.port);
  const token = randomBytes(16).toString("hex");
  process.env.PORT = String(port);
  process.env.COCKPIT_HOST = "127.0.0.1";
  process.env.COCKPIT_TOKEN = token;
  const { CONFIG_PATH, startLanAccess } = await import("./server.mjs"); // reads the env above at import time
  // Tests ask for any free port, and must not take the stable LAN one either.
  void startLanAccess(preferred.port === 0 ? 0 : DEFAULT_LAN_PORT);
  // Main's own shortcuts and the native menu keep these until a restart; the server tells the page.
  const { shortcuts } = await startupKeybindings(CONFIG_PATH);

  const origin = `http://127.0.0.1:${port}`;
  // No native title bar and no native window buttons: the page draws its own one-row title bar
  // (menu, drag region, minimize / maximize / close). macOS keeps its native traffic lights.
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 520,
    minHeight: 400,
    title: "cw cockpit",
    icon: ICON,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    // macOS: centre the traffic lights in the page's title row (--menubar-height); ignored elsewhere.
    trafficLightPosition: { x: 12, y: 9 },
    autoHideMenuBar: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: fileURLToPath(new URL("./desktop-preload.cjs", import.meta.url)),
    },
  });
  registerWindowControls({ ipcMain, win, origin });
  registerDesktopTheme({ ipcMain, win, origin, nativeTheme });
  registerDesktopPower({ ipcMain, win, origin, powerSaveBlocker });
  const keyCapture = registerKeyCapture({ ipcMain, win, origin });
  app.setName("cw cockpit");
  // Quit, restart and every way of closing the window wait for the page to agree (unsaved editor changes).
  const exitGuard = createExitGuard({ ipcMain, win, origin, forceExit: () => app.exit(0) });
  win.on("close", exitGuard.onWindowClose);
  const mainActions = createMainActions({
    app,
    win,
    dialog,
    guarded: exitGuard.guarded,
    // The relaunched instance inherits process.env, from which the debug switch was scrubbed:
    // put it back so a restart mid-diagnosis keeps the DevTools port.
    relaunch: () => {
      if (debug.port !== null) process.env.COCKPIT_REMOTE_DEBUG_PORT = String(debug.port);
      app.relaunch();
    },
    shortcuts,
    helpShortcuts: () => readLiveShortcuts(CONFIG_PATH),
    capturing: () => keyCapture.active,
  });
  // Keys: main-scope shortcuts are consumed here, before the page (or a terminal) sees them.
  win.webContents.on("before-input-event", mainActions.handleInput);
  // Clicks: main-scope ids run here; app-scope ids go to the page's dispatcher.
  const menuTemplate = desktopMenu({
    shortcuts,
    action: (id) => {
      if (win.isDestroyed() || mainActions.run(id)) return;
      void win.webContents
        .executeJavaScript(
          `window.dispatchEvent(new CustomEvent(${JSON.stringify(DESKTOP_ACTION_EVENT)}, { detail: ${JSON.stringify(id)} }))`,
          true,
        )
        .catch((err) => console.error("Desktop action failed:", err));
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));
  const fromPage = { ipcMain, win, origin };
  onFromPage(fromPage, "cockpit:app-action", (id) => {
    if (typeof id === "string") mainActions.run(id); // run() refuses anything but a main-scope registry id
  });
  onFromPage(fromPage, "cockpit:menu-popup", (name, x, y) => {
    if (typeof name !== "string") return;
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
    if (!isOwnOrigin(url, origin)) {
      event.preventDefault();
      if (isWebUrl(url)) shell.openExternal(url);
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) shell.openExternal(url);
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
