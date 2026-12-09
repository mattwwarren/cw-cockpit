// Closing a tab on the operator's request ends the terminals in it; with something still running it
// asks first. Claude background sessions are only detached: they are meant to outlive their view.
// closeTab (tabs.js) stays the plain "take this tab away", which moves and exited sessions use.
// This module is outside the import cycle: only app.js and desktop-actions.js import it.
import { postJson } from "../core/api.js";
import { confirmDialog } from "../core/confirm.js";
import { closestFrom, reportError } from "../core/dom.js";
import { state } from "../core/state.js";
import { leavesOf } from "../lib/layout.js";
import { closeTabFlow, closeTargets, closeWarning, endFailure } from "../lib/tab-close.js";
import { tabOf } from "./pane-move.js";
import { inTabNameField } from "./tab-rename.js";
import { closeTab } from "./tabs.js";

const closing = new WeakSet();

/** What runs in each of these terminals, or null when the check failed (the operator is asked anyway). */
async function runningIn(names) {
  try {
    return (await postJson("/api/terminals/activity", { names })).running;
  } catch {
    return null;
  }
}

/** Ends the terminals; one that is already gone counts as ended. @returns {Promise<string[]>} why each failure failed */
async function endTerminals(names) {
  const results = await Promise.allSettled(names.map((name) => postJson("/api/terminals/kill", { name })));
  return results.flatMap((r) => (r.status === "rejected" && r.reason.status !== 404 ? [r.reason.message] : []));
}

/** Every way an operator closes a tab lands here: its × button, a middle-click and the shortcut. */
export async function requestCloseTab(tab) {
  if (closing.has(tab)) return;
  closing.add(tab);
  try {
    for (const pane of leavesOf(tab.root)) if (pane.confirmClose && !(await pane.confirmClose())) return;
    const result = await closeTabFlow({
      targets: () => (state.tabList.includes(tab) ? closeTargets(leavesOf(tab.root)) : null),
      check: runningIn,
      ask: (running) => confirmDialog({ ...closeWarning(running), keepLabel: "Keep tab", confirmLabel: "Close tab" }),
      end: endTerminals,
    });
    if (result.outcome !== "ended") return;
    if (result.failures.length) return reportError(endFailure(result.total, result.failures));
    // An ended session can already have taken its pane, and with the last one the tab, away.
    if (state.tabList.includes(tab)) closeTab(tab);
  } catch (err) {
    reportError(`Could not close the tab: ${err.message}`);
  } finally {
    closing.delete(tab);
  }
}

export function initTabClose() {
  document.addEventListener("click", (event) => {
    const tab = tabOf(closestFrom(event, "#tabs .tab .x")?.closest(".tab"));
    if (tab) void requestCloseTab(tab);
  });
  // Middle-click closes like the × button. mousedown is cancelled so Linux does not start autoscroll
  // or paste the primary selection. The name field keeps its own middle-click.
  document.addEventListener("mousedown", (event) => {
    if (event.button === 1 && closestFrom(event, "#tabs .tab") && !inTabNameField(event)) event.preventDefault();
  });
  document.addEventListener("auxclick", (event) => {
    if (event.button !== 1 || inTabNameField(event)) return;
    const tab = tabOf(closestFrom(event, "#tabs .tab"));
    if (!tab) return;
    event.preventDefault();
    void requestCloseTab(tab);
  });
}
