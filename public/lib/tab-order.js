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

/** How long a non-cycling switch must sit idle before focus mode settles (e2e waits derive from this). */
export const FOCUS_SETTLE_MS = 400;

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
 * Groups that were folded before a switch and unfolded only to show its target are "temporary":
 * settling folds them back, even when you end up where you started (A to B to A leaves B folded as
 * it was). Groups the operator opened by hand are never temporary. `initialWorkspace` (the restored
 * active tab's) counts as already settled, so the saved fold state stands until the operator
 * settles somewhere else.
 * @param {{ settleMs?: number, initialWorkspace?: string | null }} [options]
 */
export function createFocusMode({ settleMs = FOCUS_SETTLE_MS, initialWorkspace = null } = {}) {
  let settled = initialWorkspace;
  let current = initialWorkspace;
  let cycling = false;
  // Groups the operator opened by hand while a settle was pending: that settle leaves them open.
  const kept = new Set();
  // Groups this machine unfolded for a switch and has not folded back yet.
  const temporary = new Set();
  /** @returns {FocusPlan} */
  const nothing = () => ({ unfold: [], fold: [], scheduleIdleIn: null });
  const pending = () => current !== settled || temporary.size > 0;

  /** @param {string[]} openGroups @returns {FocusPlan} */
  function settle(openGroups) {
    cycling = false;
    const target = current;
    if (target === null) return nothing();
    const moved = target !== settled;
    settled = target;
    // Moving to another workspace folds every other open group; staying put only undoes the
    // groups opened on the way.
    const fold = openGroups.filter(
      (workspace) => workspace !== target && !kept.has(workspace) && (moved || temporary.has(workspace)),
    );
    kept.clear();
    temporary.clear();
    if (!moved && fold.length === 0) return nothing();
    return { unfold: moved ? [target] : [], fold, scheduleIdleIn: null };
  }

  return {
    /**
     * @param {string} workspace  the workspace of the tab just activated
     * @param {{ cycling: boolean }} how
     * @param {string[]} openGroups  groups unfolded right now, before this switch unfolds anything
     * @returns {FocusPlan}
     */
    onSwitch(workspace, how, openGroups) {
      const changed = workspace !== current;
      current = workspace;
      cycling = how.cycling;
      if (workspace !== settled && !openGroups.includes(workspace)) temporary.add(workspace);
      return {
        unfold: changed ? [workspace] : [],
        fold: [],
        scheduleIdleIn: !how.cycling && pending() ? settleMs : null,
      };
    },
    /** Ctrl released. Settles only if a cycle was in progress. @param {string[]} openGroups */
    onCycleEnd(openGroups) {
      return cycling ? settle(openGroups) : nothing();
    },
    /** The idle timer fired. A cycle in progress is settled by Ctrl's release, never by the clock. @param {string[]} openGroups */
    onIdle(openGroups) {
      return cycling ? nothing() : settle(openGroups);
    },
    /** The operator opened or folded a group by hand. @param {string} workspace @param {boolean} open */
    onManualToggle(workspace, open) {
      temporary.delete(workspace);
      if (open && pending()) kept.add(workspace);
      else kept.delete(workspace);
    },
  };
}
