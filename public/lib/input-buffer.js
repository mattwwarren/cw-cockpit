// Keystrokes typed while a terminal's WebSocket is still connecting: kept, in order, up to a limit,
// and sent when the socket opens. Pure; the pane decides when to push, drain or clear.

export const INPUT_BUFFER_LIMIT = 64 * 1024; // characters (JS string length), far beyond typing speed

/** @param {number} [limit] */
export function createInputBuffer(limit = INPUT_BUFFER_LIMIT) {
  /** @type {string[]} */
  let chunks = [];
  let size = 0;
  let overflowed = false;
  return {
    /**
     * Keeps `data` unless it would take the buffer past the limit; nothing is cut in the middle.
     * After one refusal every push is refused until drain() or clear(): a stream with a hole in
     * it must not be replayed (later keystrokes only make sense after the ones that were lost).
     * @param {string} data
     * @returns {boolean} whether it was kept
     */
    push(data) {
      if (overflowed || size + data.length > limit) {
        overflowed = true;
        return false;
      }
      chunks.push(data);
      size += data.length;
      return true;
    },
    /** Everything kept so far, in typing order; empties the buffer. */
    drain() {
      const out = chunks;
      chunks = [];
      size = 0;
      overflowed = false;
      return out;
    },
    /** Forgets everything (the connection failed: input for a session that never opened is not replayed). */
    clear() {
      chunks = [];
      size = 0;
      overflowed = false;
    },
    /** Whether input was refused since the last drain() or clear(): the kept chunks have a gap after them. */
    get overflowed() {
      return overflowed;
    },
    get size() {
      return size;
    },
  };
}
