// Desktop shell: runs the cockpit server in-process on loopback and shows it in
// a native window (no browser tab). Same code runs on Linux and macOS.
//
//   pnpm desktop
//
// The phone/LAN server is separate (COCKPIT_HOST=<lan-ip> node server.mjs); this
// window always talks to its own loopback server on a free port.

import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { app, BrowserWindow, Menu, shell } from "electron";

/** @returns {Promise<number>} */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        probe.close(() => reject(new Error("probe server has no TCP address")));
        return;
      }
      const { port } = address;
      probe.close(() => resolve(port));
    });
  });
}

// Not a top-level await: Electron holds 'ready' until an ESM entry finishes
// evaluating, so awaiting whenReady() at the top level never resolves.
async function main() {
  await app.whenReady();

  const port = await freePort();
  const token = randomBytes(16).toString("hex");
  process.env.PORT = String(port);
  process.env.COCKPIT_HOST = "127.0.0.1";
  process.env.COCKPIT_TOKEN = token;
  await import("./server.mjs"); // reads the env above at import time

  const origin = `http://127.0.0.1:${port}`;
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 520,
    minHeight: 400,
    title: "cw cockpit",
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  Menu.setApplicationMenu(null);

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

  await win.loadURL(`${origin}/?t=${token}`);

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
