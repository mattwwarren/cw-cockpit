// Real X11 mouse input for e2e tests, for the one thing CDP cannot reach: a window's own
// draggable regions. Playwright's page.mouse enters at the renderer, so Electron's `app-region`
// handling (drag to move, double-click to maximize) never sees it. XTest events go through the X
// server like a physical mouse, so the window manager and Electron treat them as real.
//
// Implemented with python3 + ctypes so the harness needs no extra package; python3 is already a
// repo prerequisite (the PTY bridge). libX11 comes with Electron, but libXtst is NOT an Electron
// dependency (checked with ldd): it is a prerequisite of the e2e suite itself (apt: libxtst6;
// scripts/ci-local.sh and ci.yml say so).

import { spawnSync } from "node:child_process";

const CLICK_PAUSE_S = 0.06;
const SCRIPT = `
import ctypes, sys, time
display, x, y, clicks = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
x11 = ctypes.CDLL("libX11.so.6")
xtst = ctypes.CDLL("libXtst.so.6")
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
xtst.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
xtst.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
dpy = x11.XOpenDisplay(display.encode())
if not dpy:
    sys.exit("cannot open X display " + display)
xtst.XTestFakeMotionEvent(dpy, -1, x, y, 0)
x11.XSync(dpy, 0)
time.sleep(0.1)
for _ in range(clicks):
    for pressed in (1, 0):
        xtst.XTestFakeButtonEvent(dpy, 1, pressed, 0)
        x11.XSync(dpy, 0)
        time.sleep(${CLICK_PAUSE_S})
x11.XCloseDisplay(dpy)
`;

/**
 * Left-clicks `clicks` times in quick succession at a screen position, as the X server would
 * deliver a physical mouse (a double-click is `clicks = 2`).
 * @param {{display: string, x: number, y: number, clicks?: number}} where  screen pixels on `display`
 */
export function xClick({ display, x, y, clicks = 1 }) {
  const result = spawnSync(
    "python3",
    ["-I", "-c", SCRIPT, display, String(Math.round(x)), String(Math.round(y)), String(clicks)],
    { encoding: "utf8" },
  );
  if (result.status !== 0)
    throw new Error(`X input failed (python3 + libXtst needed): ${result.stderr || result.error}`);
}

/**
 * The screen position of a point in the first window's page (CSS pixels from the page's top-left),
 * and the display the app runs on. Accounts for window position and display scaling.
 * @param {import("playwright-core").ElectronApplication} app
 * @param {{x: number, y: number}} point
 * @returns {Promise<{display: string, x: number, y: number}>}
 */
export async function pagePointOnScreen(app, point) {
  return app.evaluate(({ BrowserWindow, screen }, p) => {
    const win = BrowserWindow.getAllWindows()[0];
    const zoom = win.webContents.getZoomFactor();
    const content = win.getContentBounds();
    const screenPoint = screen.dipToScreenPoint({
      x: content.x + Math.round(p.x * zoom),
      y: content.y + Math.round(p.y * zoom),
    });
    return { display: process.env.DISPLAY ?? "", x: screenPoint.x, y: screenPoint.y };
  }, point);
}
