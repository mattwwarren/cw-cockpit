// What closing a tab ends, and the words of the warning and of a failure. Pure: no DOM.
import { KIND_TMUX } from "./kinds.js";

const SHOWN = 4;

/**
 * The terminals that closing a tab ends: its live tmux panes. A Claude background session is only
 * detached (it is meant to outlive its view), and a terminal that ended stays resumable.
 * @param {{ kind: string, sid: string, ended?: boolean }[]} leaves  the tab's panes
 * @returns {string[]} session names
 */
export function closeTargets(leaves) {
  return leaves.filter((pane) => pane.kind === KIND_TMUX && !pane.ended).map((pane) => pane.sid);
}

/** "a, b, c, d and 2 more", without repeats. @param {string[]} items */
function listed(items) {
  const unique = [...new Set(items)];
  const shown = unique.slice(0, SHOWN).join(", ");
  const extra = unique.length - SHOWN;
  return extra > 0 ? `${shown} and ${extra} more` : shown;
}

/**
 * @param {string[] | null} running  command names, or null when the check itself failed
 * @returns {{ title: string, body: string }}
 */
export function closeWarning(running) {
  if (running === null) {
    return {
      title: "Close this tab?",
      body: "The cockpit could not check whether anything is still running here. Closing the tab ends its terminals.",
    };
  }
  return { title: "End running processes?", body: `Closing this tab ends ${listed(running)}.` };
}

/**
 * Why the tab stayed open when some of its terminals could not be ended.
 * @param {number} total  terminals the close tried to end
 * @param {string[]} reasons  one per terminal that is still running
 */
export function endFailure(total, reasons) {
  const ended = total - reasons.length;
  const still = `${reasons.length === total ? "Its terminals are" : `${reasons.length} of its ${total} terminals are`} still running`;
  return `Could not close the tab: ${listed(reasons)}. ${still}${ended > 0 ? `; ${ended} ended` : ""}.`;
}
