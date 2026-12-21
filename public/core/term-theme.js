// The terminal colours, read from the page's tokens (--term-*). They differ per theme, so a terminal
// reads them when it is created and again whenever the theme changes (features/theme.js).

/** @returns {{ background: string, foreground: string, selectionBackground: string }} */
export function readTermTheme() {
  const cs = getComputedStyle(document.documentElement);
  return {
    background: cs.getPropertyValue("--term-bg").trim(),
    foreground: cs.getPropertyValue("--term-fg").trim(),
    selectionBackground: cs.getPropertyValue("--term-selection").trim(),
  };
}
