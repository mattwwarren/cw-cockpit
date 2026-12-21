// Applies the configured appearance (config.json `appearance`, served with the launchers) to the page:
// the theme (theme.js), the font of the fixed-width text and every terminal, and the terminal text size. The values go to
// the root as custom properties (the only inline style allowed); open terminals take them and refit.
// Called on every launcher refresh, so it does nothing when nothing changed.
import { state } from "../core/state.js";
import { fontStack, termSize } from "../lib/appearance.js";
import { applyTheme } from "./theme.js";

const root = document.documentElement;
let applied = "";

/** @param {{ fontFamily?: string | null, fontSize?: number | null, theme?: string } | undefined} appearance */
export function applyAppearance(appearance) {
  applyTheme(appearance?.theme);
  const key = JSON.stringify([appearance?.fontFamily ?? null, appearance?.fontSize ?? null]);
  if (key === applied) return;
  applied = key;
  // The token's own stack, read with any earlier override taken off.
  root.style.removeProperty("--font-mono");
  const stack = fontStack(appearance?.fontFamily, getComputedStyle(root).getPropertyValue("--font-mono"));
  const size = termSize(appearance?.fontSize);
  if (stack) root.style.setProperty("--font-mono", stack);
  if (size) root.style.setProperty("--font-term", size);
  else root.style.removeProperty("--font-term");
  const cs = getComputedStyle(root);
  const family = cs.getPropertyValue("--font-mono").trim();
  const px = Number.parseFloat(cs.getPropertyValue("--font-term"));
  for (const pane of state.panes.values()) {
    if (!pane.term) continue;
    const changed = pane.term.options.fontFamily !== family || pane.term.options.fontSize !== px;
    if (!changed) continue;
    pane.term.options.fontFamily = family;
    pane.term.options.fontSize = px;
    // A pane in a background tab has no size yet: it fits when it is first shown.
    if (pane.mounted) pane.fit.fit();
  }
}
