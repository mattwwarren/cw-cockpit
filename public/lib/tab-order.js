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
 * @typedef {{ unfold: string[], fold: string[], scheduleIdleIn: number | null }} FocusPlan
 *   What the caller does next: unfold and fold these workspaces' groups, and (re)arm the single
 *   settle timer for `scheduleIdleIn` ms (null: leave it unarmed).
 */

/**
 * Focus mode: the group of the workspace you settle in is unfolded and the other open groups fold,
 * but never while the operator is rapid-cycling with Ctrl+Tab. Pure state machine with no timers;
 * the caller owns the one setTimeout and calls `onIdle` when it fires, and calls `onCycleEnd` when
 * Ctrl is released. `workspace` is whatever string identifies a group (its directory).
 *
 * A switch is "cycling" when it came from Ctrl+Tab / Ctrl+PageUp/Down: it only unfolds the target
 * so the selection is visible and arms no timer. Any other switch arms the idle timer. Settling
 * on a workspace different from the last settled one unfolds it and folds every other open group.
 * `initialWorkspace` (the restored active tab's) counts as already settled, so the saved fold state
 * stands until the operator settles somewhere else.
 * @param {{ settleMs?: number, initialWorkspace?: string | null }} [options]
 */
export function createFocusMode({ settleMs = 400, initialWorkspace = null } = {}) {
  let settled = initialWorkspace;
  let current = initialWorkspace;
  let cycling = false;
  // Groups the operator opened by hand while a settle was pending: that settle leaves them open.
  const kept = new Set();
  /** @returns {FocusPlan} */
  const nothing = () => ({ unfold: [], fold: [], scheduleIdleIn: null });

  /** @param {string[]} openGroups @returns {FocusPlan} */
  function settle(openGroups) {
    cycling = false;
    if (current === null || current === settled) {
      kept.clear();
      return nothing();
    }
    const target = current;
    settled = target;
    const fold = openGroups.filter((workspace) => workspace !== target && !kept.has(workspace));
    kept.clear();
    return { unfold: [target], fold, scheduleIdleIn: null };
  }

  return {
    /**
     * @param {string} workspace  the workspace of the tab just activated
     * @param {{ cycling: boolean }} how
     * @param {string[]} _openGroups  unused: a switch never folds
     * @returns {FocusPlan}
     */
    onSwitch(workspace, how, _openGroups) {
      const changed = workspace !== current;
      current = workspace;
      cycling = how.cycling;
      const unfold = changed ? [workspace] : [];
      const pending = current !== settled;
      return { unfold, fold: [], scheduleIdleIn: !how.cycling && pending ? settleMs : null };
    },
    /** Ctrl released. Settles only if a cycle was in progress. @param {string[]} openGroups */
    onCycleEnd(openGroups) {
      return cycling ? settle(openGroups) : nothing();
    },
    /** The idle timer fired. @param {string[]} openGroups */
    onIdle(openGroups) {
      return settle(openGroups);
    },
    /** The operator opened or folded a group by hand. @param {string} workspace @param {boolean} open */
    onManualToggle(workspace, open) {
      if (open && current !== settled) kept.add(workspace);
      else kept.delete(workspace);
    },
  };
}
