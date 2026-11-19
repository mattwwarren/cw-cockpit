// Keys a terminal pane translates before they reach the program. Pure: no DOM, importable from node.

/**
 * What Shift+Enter sends: ESC CR, the bytes of Alt+Enter, which programs such as Claude Code read as
 * "new line". A terminal has no code of its own for Shift+Enter: xterm would send a plain Enter.
 */
export const NEWLINE_INPUT = "\u001b\r";

/**
 * @param {{ key: string, shiftKey: boolean, ctrlKey: boolean, altKey: boolean, metaKey: boolean, isComposing?: boolean }} event
 * @returns {boolean}
 */
export function isNewlineKey(event) {
  return (
    event.key === "Enter" && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing
  );
}
