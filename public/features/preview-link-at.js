// Maps a click on a terminal to the preview link printed under it.
import { findPreviewLinks } from "../lib/preview-links.js";

/**
 * The preview link under a click on this pane's terminal, or null. The cell is found from the
 * screen's box and the terminal's grid; the line is the buffer row under it (the viewport's top
 * plus the row), read as one row of text.
 * @param {any} term
 * @param {{ dir: string }} pane
 * @param {MouseEvent} event
 */
export function previewLinkAt(term, pane, event) {
  const screen = term.element?.querySelector(".xterm-screen");
  if (!screen) return null;
  const box = screen.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const col = Math.min(term.cols - 1, Math.floor(((event.clientX - box.left) / box.width) * term.cols));
  const viewRow = Math.min(term.rows - 1, Math.floor(((event.clientY - box.top) / box.height) * term.rows));
  const buffer = term.buffer.active;
  const line = buffer.getLine(buffer.viewportY + viewRow)?.translateToString(true) ?? "";
  return findPreviewLinks(line, pane.dir).find((link) => col >= link.start && col < link.end) ?? null;
}
