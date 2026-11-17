// Pure tab-order maths: no DOM, no state. Importable from node for unit tests.

/**
 * The index after moving `delta` tabs from `current`, wrapping at both ends. With no current tab
 * (-1) forward starts at the first tab and backward at the last. With no tabs it is -1.
 * @param {number} count
 * @param {number} current
 * @param {number} delta  1 for next, -1 for previous
 * @returns {number}
 */
export function nextIndex(count, current, delta) {
  if (count <= 0) return -1;
  if (current < 0) return delta > 0 ? 0 : count - 1;
  return (((current + delta) % count) + count) % count;
}

/**
 * The index a "go to tab n" shortcut selects: 1-8 are positional, 9 is always the last tab (the
 * browser convention). Null when there is no such tab.
 * @param {number} count
 * @param {number} n
 * @returns {number | null}
 */
export function gotoIndex(count, n) {
  if (count <= 0 || !Number.isInteger(n)) return null;
  if (n === 9) return count - 1;
  if (n >= 1 && n <= 8 && n <= count) return n - 1;
  return null;
}

/**
 * The index after moving `delta` places, clamped to the first and last tab (never wraps). An index
 * outside the list, or an empty list, comes back unchanged.
 * @param {number} count
 * @param {number} index
 * @param {number} delta
 * @returns {number}
 */
export function shiftIndex(count, index, delta) {
  if (count <= 0 || index < 0 || index >= count) return index;
  return Math.max(0, Math.min(count - 1, index + delta));
}

/**
 * Where a dragged tab lands: how many of the other tabs' centres lie strictly left of the pointer.
 * @param {number[]} centers  x of each other tab's centre, in strip order
 * @param {number} x
 * @returns {number}
 */
export function dropIndex(centers, x) {
  return centers.filter((c) => c < x).length;
}
