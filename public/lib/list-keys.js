// The keys that move through a list of items (menu items, tabs, listbox options). Pure: each widget
// keeps its own focus handling and only asks where the key leads. Arrows step (wrapping round the
// ends, or stopping at them, as the widget's pattern says), Home and End jump to the first and last.

/**
 * @param {number} count  how many items there are
 * @param {number} current  index of the current item (-1 when none is)
 * @param {string} key  a KeyboardEvent key
 * @param {{ wrap: boolean, horizontal?: boolean }} how  `wrap`: past the end continues at the other; `horizontal`: Left/Right instead of Up/Down
 * @returns {number | null}  the index to move to, or null when `key` is not a navigation key here
 */
export function navigateKey(count, current, key, { wrap, horizontal = false }) {
  if (count <= 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const [back, forward] = horizontal ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  const step = key === forward ? 1 : key === back ? -1 : 0;
  if (step === 0) return null;
  return wrap ? (current + step + count) % count : Math.min(Math.max(current + step, 0), count - 1);
}
