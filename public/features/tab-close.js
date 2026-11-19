// Closing a tab on the operator's request ends the terminals in it; with something still running it
// asks first. Claude background sessions are only detached: they are meant to outlive their view.
// closeTab (tabs.js) stays the plain "take this tab away", which moves and exited sessions use.
// This module is outside the import cycle: only app.js and desktop-actions.js import it.
import { postJson } from "../core/api.js";
import { closestFrom, el, reportError } from "../core/dom.js";
import { state } from "../core/state.js";
import { KIND_TMUX } from "../lib/kinds.js";
import { leavesOf } from "../lib/layout.js";
import { closeWarning } from "../lib/tab-close.js";
import { tabOf } from "./pane-move.js";
import { closeTab } from "./tabs.js";

let serial = 0;
const closing = new WeakSet();

/** What runs in these terminals, or null when the check failed (the operator is asked anyway). */
async function runningIn(names) {
  if (!names.length) return [];
  try {
    const { running } = await postJson("/api/terminals/activity", { names });
    return Object.values(running).flat();
  } catch {
    return null;
  }
}

/** The warning. Keep tab has focus, and Esc is the same answer. @returns {Promise<boolean>} close? */
function askToClose(running) {
  const { title, body } = closeWarning(running);
  return new Promise((resolve) => {
    const dialog = /** @type {HTMLDialogElement} */ (el("dialog", "launch-values"));
    const form = el("div", "launch-values-form");
    const heading = el("h2", "launch-values-title", title);
    const text = el("p", "launch-values-hint", body);
    heading.id = `tab-close-title-${++serial}`;
    text.id = `tab-close-text-${serial}`;
    dialog.setAttribute("aria-labelledby", heading.id);
    dialog.setAttribute("aria-describedby", text.id);
    const actions = el("div", "launch-values-actions");
    const keep = /** @type {HTMLButtonElement} */ (el("button", "launch-values-btn launch-values-primary", "Keep tab"));
    const close = /** @type {HTMLButtonElement} */ (
      el("button", "launch-values-btn launch-values-danger", "Close tab")
    );
    keep.type = "button";
    close.type = "button";
    let confirmed = false;
    keep.addEventListener("click", () => dialog.close());
    close.addEventListener("click", () => {
      confirmed = true;
      dialog.close();
    });
    dialog.addEventListener(
      "close",
      () => {
        dialog.remove();
        resolve(confirmed);
      },
      { once: true },
    );
    actions.append(keep, close);
    form.append(heading, text, actions);
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
    keep.focus();
  });
}

/** Ends the terminals; one that is already gone counts as ended. Throws when one could not be ended. */
async function endTerminals(names) {
  const results = await Promise.allSettled(names.map((name) => postJson("/api/terminals/kill", { name })));
  const failed = results.find((r) => r.status === "rejected" && r.reason.status !== 404);
  if (failed?.status === "rejected") throw failed.reason;
}

/** Every way an operator closes a tab lands here: its × button, a middle-click and the shortcut. */
export async function requestCloseTab(tab) {
  if (closing.has(tab)) return;
  closing.add(tab);
  const returnTo = document.activeElement;
  try {
    // A terminal that ended with its tmux server has nothing to end, and stays resumable from the tree.
    const names = leavesOf(tab.root)
      .filter((pane) => pane.kind === KIND_TMUX && !pane.ended)
      .map((pane) => pane.sid);
    const running = await runningIn(names);
    if ((running === null || running.length > 0) && !(await askToClose(running))) {
      if (returnTo instanceof HTMLElement) returnTo.focus();
      return;
    }
    await endTerminals(names);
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
    if (event.button === 1 && closestFrom(event, "#tabs .tab") && !closestFrom(event, ".tabname"))
      event.preventDefault();
  });
  document.addEventListener("auxclick", (event) => {
    if (event.button !== 1 || closestFrom(event, ".tabname")) return;
    const tab = tabOf(closestFrom(event, "#tabs .tab"));
    if (!tab) return;
    event.preventDefault();
    void requestCloseTab(tab);
  });
}
