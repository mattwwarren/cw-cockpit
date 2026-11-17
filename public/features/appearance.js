// Applies the configured appearance (config.json `appearance`, served with the launchers) to the page:
// one font family for all text, terminals included, and the terminal text size. The values go to
// the root as custom properties (the only inline style allowed); open terminals are told and refit.
import { state } from "../core/state.js";
import { fontStack, termSize } from "../lib/appearance.js";

const root = document.documentElement;
// The token values, read once before anything overrides them.
const tokenStack = getComputedStyle(root).getPropertyValue("--font-mono");

/** @param {{ fontFamily?: string | null, fontSize?: number | null } | undefined} appearance */
export function applyAppearance(appearance) {
  const stack = fontStack(appearance?.fontFamily, tokenStack);
  const size = termSize(appearance?.fontSize);
  if (stack) root.style.setProperty("--font-mono", stack);
  else root.style.removeProperty("--font-mono");
  if (size) root.style.setProperty("--font-term", size);
  else root.style.removeProperty("--font-term");
  const cs = getComputedStyle(root);
  const family = cs.getPropertyValue("--font-mono").trim();
  const px = Number.parseFloat(cs.getPropertyValue("--font-term"));
  for (const pane of state.panes.values()) {
    if (!pane.term) continue;
    if (pane.term.options.fontFamily !== family) pane.term.options.fontFamily = family;
    if (pane.term.options.fontSize !== px) pane.term.options.fontSize = px;
    if (pane.mounted) pane.fit.fit();
  }
}
