// The in-page key dispatcher: one capture-phase keydown listener for every app-scope shortcut in
// the registry. Capture on window runs before xterm's own handler, so a registered shortcut is
// consumed here and never reaches a focused terminal; unregistered keys are untouched. Main-scope
// shortcuts (quit, restart, zoom...) are handled by the Electron main process and ignored here.
import { matchShortcut } from "../lib/shortcuts.js";
import { runAppAction } from "./desktop-actions.js";

export function initKeyboard() {
  window.addEventListener(
    "keydown",
    (event) => {
      const shortcut = matchShortcut(event, navigator.platform);
      if (shortcut?.scope !== "app") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat && !shortcut.repeat) return;
      runAppAction(shortcut.id);
    },
    true,
  );
}
