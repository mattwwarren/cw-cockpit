// Words for a terminal whose tmux session ended with its tmux server (a reboot or a shutdown) and
// that the cockpit can start again: pure, so node tests can pin them.

/**
 * A terminal that ended with its tmux server. `resumable: false`: nothing was recorded to start it
 * again (it predates the record, or was forgotten).
 * @typedef {{ name: string, dir: string, label: string, claude: boolean, resumable?: boolean }} EndedTerminal
 */

/**
 * The banner on an ended terminal's pane (a button: pressing it resumes).
 * @param {{ claude: boolean, resumable?: boolean } | null | undefined} ended
 */
export function endedText(ended) {
  if (ended?.resumable === false)
    return "This terminal ended with its tmux server and nothing was recorded to start it again. Close it.";
  return ended?.claude
    ? "This Claude session ended with its terminal (a restart?). Resume the conversation."
    : "This terminal ended with its tmux server (a restart?). Start it again here.";
}

/** What the banner says while the resume is in flight. @param {{ claude: boolean } | null | undefined} ended */
export function resumingText(ended) {
  return ended?.claude ? "Resuming the conversation…" : "Starting the terminal again…";
}

/** Whether two ended states would show the same banner. @param {EndedTerminal | null} a @param {EndedTerminal | null} b */
export const sameEnded = (a, b) => a?.claude === b?.claude && a?.resumable === b?.resumable;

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
