// Words for a terminal whose tmux session ended with its tmux server (a reboot or a shutdown) and
// that the cockpit can start again: pure, so node tests can pin them.

/** @typedef {{ name: string, dir: string, label: string, claude: boolean }} EndedTerminal */

/**
 * The banner on an ended terminal's pane (a button: pressing it resumes).
 * @param {{ claude: boolean } | null | undefined} ended
 */
export function endedText(ended) {
  return ended?.claude
    ? "This Claude session ended with its terminal (a restart?). Resume the conversation."
    : "This terminal ended with its tmux server (a restart?). Start it again here.";
}

/** What the banner says while the resume is in flight. @param {{ claude: boolean } | null | undefined} ended */
export function resumingText(ended) {
  return ended?.claude ? "Resuming the conversation…" : "Starting the terminal again…";
}

/**
 * Validates one entry of /api/terminals' `ended` list; anything malformed is dropped.
 * @param {unknown} raw
 * @returns {EndedTerminal | null}
 */
export function cleanEnded(raw) {
  if (!raw || typeof raw !== "object") return null;
  const { name, dir, label, claude } = /** @type {Record<string, unknown>} */ (raw);
  if (typeof name !== "string" || typeof dir !== "string" || typeof label !== "string") return null;
  return { name, dir, label, claude: claude === true };
}
