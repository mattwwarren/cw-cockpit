// The only door from the page into the main process. The page is untrusted input: a message is
// acted on only when it comes from our own window's webContents AND from a frame that is on our own
// origin (a navigated or embedded foreign page in the same webContents must not drive the window).
// Every page -> main channel goes through onFromPage; main.mjs and window-controls.mjs register
// nothing else on ipcMain.

/**
 * Whether `url` is on exactly `origin`. Parsed, never a string prefix: `http://127.0.0.1:12345`
 * starts with `http://127.0.0.1:1234` but is another origin.
 * @param {unknown} url
 * @param {string} origin
 */
export function isOwnOrigin(url, origin) {
  if (typeof url !== "string") return false;
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/**
 * Where a link may be opened outside the window: web pages only (never file:, a custom scheme, ...).
 * @param {unknown} url
 */
export function isWebUrl(url) {
  if (typeof url !== "string") return false;
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Registers `handler` for `channel`, called with the message's arguments only when the sender is
 * `win`'s own page frame on `origin`. Handlers still validate their arguments.
 * @param {{ ipcMain: Pick<import("electron").IpcMain, "on">, win: import("electron").BrowserWindow, origin: string }} deps
 * @param {string} channel
 * @param {(...args: unknown[]) => void} handler
 */
export function onFromPage({ ipcMain, win, origin }, channel, handler) {
  ipcMain.on(channel, (event, ...args) => {
    if (win.isDestroyed() || event.sender !== win.webContents) return;
    if (!isOwnOrigin(event.senderFrame?.url, origin)) return;
    handler(...args);
  });
}
