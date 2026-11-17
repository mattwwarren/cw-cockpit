// Applies the configured appearance (config.json `appearance`, served with the launchers) to the page:
// one font family for all text, terminals included, and the terminal text size. The values go to
// the root as custom properties (the only inline style allowed); open terminals are told and refit.
import { state } from "../core/state.js";
import { fontStack, termSize } from "../lib/appearance.js";

const root = document.documentElement;
// The token values, read once before anything overrides them.
const tokenStack = getComputedStyle(root).getPropertyValue("--font-mono");

/** @param {string} name @param {string | null} value */
function setToken(name, value) {
  if (value) root.style.setProperty(name, value);
  else root.style.removeProperty(name);
}

/** @param {{ fontFamily?: string | null, fontSize?: number | null } | undefined} appearance */
export function applyAppearance(appearance) {
  setToken("--font-mono", fontStack(appearance?.fontFamily, tokenStack));
  setToken("--font-term", termSize(appearance?.fontSize));
  const cs = getComputedStyle(root);
  const family = cs.getPropertyValue("--font-mono").trim();
  const size = Number.parseFloat(cs.getPropertyValue("--font-term"));
  for (const pane of state.panes.values()) {
    if (!pane.term) continue;
    if (pane.term.options.fontFamily !== family) pane.term.options.fontFamily = family;
    if (pane.term.options.fontSize !== size) pane.term.options.fontSize = size;
    if (pane.mounted) pane.fit.fit();
  }
}
