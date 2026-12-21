// The theme: light, dark, or the system's (config.json `appearance.theme`, served with the launchers).
// An explicit choice is the root's `data-theme` (tokens.css switches the palette on it, and the Squad
// board repaints from its own observer); "system" leaves the attribute off and the OS preference
// decides. In the desktop app main also learns the choice, so the native chrome and the page's
// prefers-color-scheme agree (and a preview frame, which follows that, does too). The last choice is
// kept in storage and applied before the first paint, so a forced theme does not flash the other one.
// Previews follow through THEME_CHANGE_EVENT. Open terminals take their colours from the tokens again whenever either the theme or the system
// preference changes.

import { state } from "../core/state.js";
import { KEYS, store } from "../core/store.js";
import { readTermTheme } from "../core/term-theme.js";
import { DEFAULT_THEME, isTheme } from "../lib/appearance.js";
import { THEME_CHANGE_EVENT } from "../lib/events.js";

const root = document.documentElement;
/** @type {import("../lib/appearance.js").Theme | null} */
let applied = null;

function retheme() {
  const theme = readTermTheme();
  for (const pane of state.panes.values()) if (pane.term) pane.term.options.theme = { ...theme };
}

/** @param {unknown} choice */
export function applyTheme(choice) {
  const theme = isTheme(choice) ? choice : DEFAULT_THEME;
  if (theme === applied) return;
  applied = theme;
  if (theme === DEFAULT_THEME) delete root.dataset.theme;
  else root.dataset.theme = theme;
  store.set(KEYS.theme, theme);
  window.CockpitDesktop?.setTheme(theme);
  retheme();
  window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT));
}

export function initTheme() {
  const saved = store.get(KEYS.theme);
  if (isTheme(saved)) applyTheme(saved);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", retheme);
}
