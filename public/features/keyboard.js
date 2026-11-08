// The in-page key dispatcher: one capture-phase keydown listener for every app-scope shortcut in
// the registry. Capture on window runs before xterm's own handler, so a registered shortcut is
// consumed here and never reaches a focused terminal; unregistered keys are untouched. Main-scope
// shortcuts (quit, restart, zoom...) are handled by the Electron main process and ignored here.
//
// It also reports the end of a Ctrl+Tab cycle (Ctrl released, or the window lost focus while Ctrl
// was held) to tab focus mode, which folds the other workspaces only then.
import { matchShortcut } from "../lib/shortcuts.js";
import { runAppAction } from "./desktop-actions.js";
import { settleTabs } from "./tab-focus.js";

export function initKeyboard() {
  window.addEventListener(
    "keydown",
    (event) => {
      const shortcut = matchShortcut(event, navigator.platform);
      if (shortcut?.scope !== "app") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat && !shortcut.repeat) return;
      runAppAction(shortcut.id, { cycling: event.ctrlKey });
    },
    true,
  );
  // A keyup with no cycle in progress is a no-op inside settleTabs, so no state is kept here.
  window.addEventListener(
    "keyup",
    (event) => {
      if (event.key === "Control") settleTabs();
    },
    true,
  );
  window.addEventListener("blur", settleTabs);
}
