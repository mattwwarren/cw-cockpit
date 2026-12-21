// The desktop window's light/dark choice. The page (public/features/theme.js) sends the configured
// theme ("system" | "light" | "dark") and main sets Electron's nativeTheme.themeSource to match, so the
// native chrome and menus, the page's prefers-color-scheme and the preview frame all agree with it.
//
// "system" normally means Electron's own reading of the desktop. On Linux that reading is empty on some
// desktops (XFCE or i3 with no xdg-desktop-portal: Electron reports light while the desktop is dark), so
// when Electron says light there we ask the desktop settings once more, best effort: `gsettings` run
// with a fixed argv (no shell) and a short timeout; any failure leaves Electron's answer standing.

import { execFile } from "node:child_process";
import { onFromPage } from "./ipc.mjs";
import { isTheme } from "./public/lib/appearance.js";

const CHANNEL = "cockpit:theme";
const GSETTINGS_TIMEOUT_MS = 1500;
const INTERFACE = "org.gnome.desktop.interface";

/** Runs a program with a fixed argv and gives its stdout. @typedef {(file: string, args: string[]) => Promise<string>} Runner */

/** @type {Runner} */
export const execRunner = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: GSETTINGS_TIMEOUT_MS, windowsHide: true, encoding: "utf8" }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
  });

/**
 * Whether the desktop settings say dark: `color-scheme` when it is set ("prefer-dark" / "prefer-light"),
 * else a GTK theme whose name says dark. Any failure is "not dark": the caller keeps Electron's answer.
 * @param {Runner} run
 */
export async function desktopPrefersDark(run) {
  /** @param {string} key */
  const read = async (key) => {
    try {
      return (await run("gsettings", ["get", INTERFACE, key])).trim().replaceAll("'", "").toLowerCase();
    } catch {
      return "";
    }
  };
  const scheme = await read("color-scheme");
  if (scheme === "prefer-dark") return true;
  if (scheme === "prefer-light") return false;
  return (await read("gtk-theme")).includes("dark");
}

/**
 * @param {{ nativeTheme: { themeSource: "system" | "light" | "dark", readonly shouldUseDarkColors: boolean },
 *   platform: string, run: Runner }} deps
 */
export function createDesktopTheme({ nativeTheme, platform, run }) {
  /** @type {"system" | "light" | "dark"} */
  let choice = "system";
  /** Whether themeSource is "dark" only because the desktop settings said so. */
  let fromSettings = false;
  let generation = 0;

  async function apply() {
    const mine = ++generation;
    if (choice !== "system") {
      fromSettings = false;
      nativeTheme.themeSource = choice;
      return;
    }
    if (platform !== "linux") {
      nativeTheme.themeSource = "system";
      return;
    }
    if (!fromSettings) {
      nativeTheme.themeSource = "system";
      if (nativeTheme.shouldUseDarkColors) return;
    }
    const dark = await desktopPrefersDark(run);
    if (mine !== generation) return; // the choice changed while the settings were read
    fromSettings = dark;
    nativeTheme.themeSource = dark ? "dark" : "system";
  }

  return {
    /** @param {"system" | "light" | "dark"} next */
    set(next) {
      choice = next;
      return apply();
    },
    /** The desktop may have changed since the last look (the window was focused again). */
    refresh() {
      return choice === "system" ? apply() : Promise.resolve();
    },
  };
}

/**
 * @param {{ ipcMain: Pick<import("electron").IpcMain, "on">, win: import("electron").BrowserWindow, origin: string,
 *   nativeTheme: import("electron").NativeTheme, platform?: string, run?: Runner }} deps
 */
export function registerDesktopTheme({
  ipcMain,
  win,
  origin,
  nativeTheme,
  platform = process.platform,
  run = execRunner,
}) {
  const theme = createDesktopTheme({ nativeTheme, platform, run });
  onFromPage({ ipcMain, win, origin }, CHANNEL, (choice) => {
    if (isTheme(choice)) void theme.set(choice);
  });
  win.on("focus", () => void theme.refresh());
  return theme;
}
