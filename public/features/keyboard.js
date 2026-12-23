// The in-page key dispatcher: one capture-phase keydown listener for every app-scope shortcut in
// the registry. Capture on window runs before xterm's own handler, so a registered shortcut is
// consumed here and never reaches a focused terminal; unregistered keys are untouched. Main-scope
// shortcuts (quit, restart, zoom...) are handled by the Electron main process and ignored here.
// Keys are matched against the shortcuts in effect (state.shortcuts), which a launcher refresh and the
// launcher editor's load replace. The editor's load brings app-scope keys only: main's stay as they are.
import { state } from "../core/state.js";
import { BINDINGS_LOADED_EVENT } from "../lib/events.js";
import { matchShortcut, withAppKeys } from "../lib/shortcuts.js";
import { runAppAction } from "./desktop-actions.js";

export function initKeyboard() {
  window.addEventListener(
    "keydown",
    (event) => {
      if (state.capturing) return; // the shortcut editor is recording: the key is its to read
      const shortcut = matchShortcut(event, navigator.platform, state.shortcuts);
      if (shortcut?.scope !== "app") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat && !shortcut.repeat) return;
      runAppAction(shortcut.id);
    },
    true,
  );
  window.addEventListener(BINDINGS_LOADED_EVENT, (event) => {
    if (event instanceof CustomEvent) state.shortcuts = withAppKeys(event.detail, state.shortcuts);
  });
}
