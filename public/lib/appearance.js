// The CSS values for the configured appearance (appearance.mjs on the server), as custom properties
// on the page's root: pure, so node tests can pin them. The token defaults live in
// styles/tokens.css; a property that is not set keeps its token.

/**
 * The --font-mono value for a configured family: that family first, then the bundled face and the
 * system stack (tokens.css), so text still draws if the font is not installed. null: the token.
 * @param {string | null | undefined} family  already validated by the server: a plain name
 * @param {string} tokenStack  the token's own value
 */
export function fontStack(family, tokenStack) {
  if (!family) return null;
  return `"${family}", ${tokenStack.trim()}`;
}

/** The --font-term value for a configured terminal size, or null for the token. @param {number | null | undefined} size */
export const termSize = (size) => (typeof size === "number" ? `${size}px` : null);
