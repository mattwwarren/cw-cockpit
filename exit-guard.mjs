// Leaving the app (Ctrl+Q, restart, the Close button, the window manager closing the window) must
// not silently throw away unsaved config-editor changes. Before any of those proceeds, main asks the
// page whether it holds unsaved work; the page answers through the one page -> main door (ipc.mjs):
//
//   main -> page   cockpit:close-request  (id)
//   page -> main   cockpit:close-reply    (id, state)
//     state "clear"    nothing unsaved: leave
//     state "asking"   the page is showing its "Discard changes?" question: wait for the answer, with no timeout
//     state "discard"  the operator chose to discard: leave
//     state "keep"     the operator chose to keep editing: stay
//
// Ctrl+Q must always quit, so a page that does not answer at all (wedged, still loading, crashed)
// gets REPLY_TIMEOUT_MS and then the app leaves anyway. A renderer that is hung also never finishes
// closing its window, so after a timeout `forceExit` ends the process FORCE_EXIT_MS later if the
// ordinary quit has not completed.

import { onFromPage } from "./ipc.mjs";

export const CLOSE_REQUEST = "cockpit:close-request";
export const CLOSE_REPLY = "cockpit:close-reply";
export const REPLY_TIMEOUT_MS = 1500;
export const FORCE_EXIT_MS = 2000;

/**
 * @param {{
 *   ipcMain: Pick<import("electron").IpcMain, "on">,
 *   win: import("electron").BrowserWindow,
 *   origin: string,
 *   timeoutMs?: number,
 *   forceExit?: () => void,
 *   forceExitMs?: number,
 * }} deps
 */
export function createExitGuard({
  ipcMain,
  win,
  origin,
  timeoutMs = REPLY_TIMEOUT_MS,
  forceExit,
  forceExitMs = FORCE_EXIT_MS,
}) {
  let nextId = 0;
  let leaving = false;
  /** @type {{ id: number, proceed: () => void, final: boolean, timer: ReturnType<typeof setTimeout> | null } | null} */
  let pending = null;

  /**
   * @param {() => void} proceed
   * @param {boolean} final a window-leaving action; a reload stays in the window, so it must not
   *   switch the guard off for the rest of the session (`leaving` latches only for `final`).
   */
  function leave(proceed, final) {
    if (final) leaving = true;
    pending = null;
    proceed();
  }

  onFromPage({ ipcMain, win, origin }, CLOSE_REPLY, (id, state) => {
    if (!pending || id !== pending.id) return;
    if (state === "asking") {
      if (pending.timer) clearTimeout(pending.timer);
      pending.timer = null;
    } else if (state === "clear" || state === "discard") {
      if (pending.timer) clearTimeout(pending.timer);
      leave(pending.proceed, pending.final);
    } else if (state === "keep") {
      if (pending.timer) clearTimeout(pending.timer);
      pending = null;
    }
  });

  /**
   * Runs `proceed` (quit, relaunch, close) once the page has no unsaved work, or the operator has
   * discarded it, or the page failed to answer in time. A newer request replaces an open one (its
   * `proceed` wins, the old id's replies are ignored): the page shows one question for both, and a
   * key pressed while an answer is still in flight is never swallowed.
   * @param {() => void} proceed
   * @param {{ final?: boolean }} [options] `final: false` for an action that keeps the window open
   *   (reload): it is still asked about, but the guard stays on afterwards.
   */
  function guarded(proceed, { final = true } = {}) {
    if (leaving || win.isDestroyed() || win.webContents.isLoading() || win.webContents.isCrashed()) {
      if (final) leaving = true;
      proceed();
      return;
    }
    // A reload must not replace a quit already waiting on the question: the operator asked to leave.
    if (pending?.final && !final) return;
    if (pending?.timer) clearTimeout(pending.timer);
    const id = ++nextId;
    pending = {
      id,
      proceed,
      final,
      timer: setTimeout(() => {
        if (pending?.id !== id) return;
        leave(proceed, final);
        // The page never answered: it may be hung, and a hung renderer never finishes closing.
        // Only a window-leaving action may end the process: a reload that times out keeps the app up.
        if (final && forceExit) setTimeout(forceExit, forceExitMs).unref();
      }, timeoutMs),
    };
    win.webContents.send(CLOSE_REQUEST, id);
  }

  return {
    guarded,
    /**
     * The window's 'close' event: whatever closes the window is held until the page agrees.
     * @param {{ preventDefault: () => void }} event
     */
    onWindowClose(event) {
      if (leaving) return;
      event.preventDefault();
      guarded(() => win.close());
    },
  };
}
