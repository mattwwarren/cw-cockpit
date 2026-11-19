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
 * @typedef {object} CloseSteps
 * @property {() => string[] | null} targets  the tab's terminals now (closeTargets), or null once the tab is gone
 * @property {(names: string[]) => Promise<Record<string, string[]> | null>} check  what runs in each; null: unknown
 * @property {(running: string[] | null) => Promise<boolean>} ask  the warning; true: go ahead
 * @property {(names: string[]) => Promise<string[]>} end  ends them; why each failure failed
 */

/**
 * Closing a tab, decided. What runs in its terminals is checked, the operator is asked when anything
 * does (or the check failed), and after a yes it is checked again: the tab's terminals are read anew
 * (one that left is not this close's to end), and one busy now that the yes did not cover is asked
 * about. A yes given without a check covers everything.
 * @param {CloseSteps} steps
 * @returns {Promise<{ outcome: "kept" | "gone" } | { outcome: "ended", total: number, failures: string[] }>}
 */
export async function closeTabFlow({ targets, check, ask, end }) {
  const agreed = new Set();
  let agreedToAll = false;
  for (;;) {
    const names = targets();
    if (names === null) return { outcome: "gone" };
    const running = names.length ? await check(names) : {};
    // The tab can change during the check too: end only the terminals that were just checked.
    const now = targets();
    if (now === null) return { outcome: "gone" };
    if (now.length !== names.length || now.some((name) => !names.includes(name))) continue;
    const uncovered = agreedToAll ? [] : running === null ? null : Object.keys(running).filter((n) => !agreed.has(n));
    if (uncovered?.length === 0) return { outcome: "ended", total: names.length, failures: await end(names) };
    if (!(await ask(running === null ? null : Object.values(running).flat()))) return { outcome: "kept" };
    if (running === null) agreedToAll = true;
    else for (const name of Object.keys(running)) agreed.add(name);
  }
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
