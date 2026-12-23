// Actions for the registry's scope:"main" shortcuts (public/lib/shortcuts.js). They run in the
// Electron main process, so quit, restart and zoom work even when the page is wedged or a
// terminal has keyboard focus. Two entry points feed this table: the window's before-input-event
// (a keypress) and the menu / page IPC (a click), so one table serves every path.

import { fromElectronInput, matchShortcut, SHORTCUTS, shortcutHelpText } from "./public/lib/shortcuts.js";

const ZOOM_STEP = 0.5;
const ZOOM_LIMIT = 5;

/**
 * @param {{
 *   app: import("electron").App,
 *   win: import("electron").BrowserWindow,
 *   dialog: import("electron").Dialog,
 *   guarded?: (proceed: () => void, options?: { final?: boolean }) => void,
 *   relaunch?: () => void,
 *   shortcuts?: import("./public/lib/shortcuts.js").Shortcut[],
 *   helpShortcuts?: () => Promise<import("./public/lib/shortcuts.js").Shortcut[]>,
 *   capturing?: () => boolean,
 * }} deps `guarded` runs leaving the app (exit-guard.mjs: unsaved editor changes are asked about first);
 *   `relaunch` schedules the restarted instance (default app.relaunch; main.mjs restores switches first);
 *   `shortcuts` are the keys main answers to, fixed for its lifetime (default: the registry);
 *   `helpShortcuts` reads the shortcuts in effect each time Help opens (default: `shortcuts`);
 *   `capturing` tells whether the page is recording a key for a shortcut: every key is then the page's
 * @returns {{run: (id: string) => boolean, handleInput: (event: import("electron").Event, input: import("electron").Input) => void}}
 */
export function createMainActions({
  app,
  win,
  dialog,
  guarded = (proceed) => proceed(),
  relaunch = () => app.relaunch(),
  shortcuts = SHORTCUTS,
  helpShortcuts = async () => shortcuts,
  capturing = () => false,
}) {
  const contents = win.webContents;
  /** @param {number} delta */
  const zoomBy = (delta) =>
    contents.setZoomLevel(Math.max(-ZOOM_LIMIT, Math.min(ZOOM_LIMIT, contents.getZoomLevel() + delta)));

  /** @type {Record<string, () => void>} */
  const actions = {
    quit: () => guarded(() => app.quit()),
    restart: () =>
      guarded(() => {
        relaunch();
        app.quit();
      }),
    // Reload throws the page's unsaved editor edits away, so it is asked about like a quit.
    reload: () => guarded(() => contents.reload(), { final: false }),
    devtools: () => contents.toggleDevTools(),
    fullscreen: () => win.setFullScreen(!win.isFullScreen()),
    minimize: () => win.minimize(),
    "close-window": () => win.close(),
    "zoom-in": () => zoomBy(ZOOM_STEP),
    "zoom-out": () => zoomBy(-ZOOM_STEP),
    "zoom-reset": () => contents.setZoomLevel(0),
    undo: () => contents.undo(),
    redo: () => contents.redo(),
    cut: () => contents.cut(),
    paste: () => contents.paste(),
    "select-all": () => contents.selectAll(),
    "show-shortcuts": async () => {
      const current = await helpShortcuts();
      if (win.isDestroyed()) return;
      void dialog.showMessageBox(win, {
        type: "info",
        title: "Keyboard shortcuts",
        message: "Keyboard shortcuts",
        detail: shortcutHelpText(process.platform, current),
      });
    },
  };

  return {
    /**
     * Runs a scope:"main" registry action by id.
     * @returns {boolean} false when the id is not a main-scope action
     */
    run(id) {
      const run = SHORTCUTS.find((s) => s.id === id)?.scope === "main" ? actions[id] : undefined;
      if (!run || win.isDestroyed()) return false;
      run();
      return true;
    },
    /** before-input-event: consume and run a main-scope shortcut; leave every other key to the page. */
    handleInput(event, input) {
      if (input.type !== "keyDown" || capturing()) return;
      const shortcut = matchShortcut(fromElectronInput(input), process.platform, shortcuts);
      if (shortcut?.scope !== "main") return;
      event.preventDefault();
      if (input.isAutoRepeat && !shortcut.repeat) return;
      actions[shortcut.id]?.();
    },
  };
}
