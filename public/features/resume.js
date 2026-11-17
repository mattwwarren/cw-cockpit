// Terminals that ended with their tmux server (a reboot): their panes stay, with a banner, and
// pressing it starts the terminal again under the same session name (a Claude Code terminal resumes
// its conversation). This module keeps each pane's ended state in line with the terminal poll and
// handles the press; panes.js reaches it only through page events. Only app.js imports it.
import { postJson } from "../core/api.js";
import { state } from "../core/state.js";
import { RESUME_REQUEST_EVENT, TERMINALS_POLLED_EVENT } from "../lib/events.js";
import { KIND_TMUX } from "../lib/kinds.js";
import { resumingText, sameEnded } from "../lib/resume.js";
import { setEnded, showBanner } from "./panes.js";

/**
 * After a poll: a work terminal that is running again (resumed from another window) attaches; one
 * that is gone takes its recorded ended state, or says it cannot be resumed when there is none.
 */
function syncEnded() {
  for (const pane of state.panes.values()) {
    if (pane.kind !== KIND_TMUX || pane.server || pane.resuming || pane.closed) continue;
    if (state.terminals.some((t) => t.name === pane.sid)) {
      if (pane.ended) setEnded(pane, null);
      continue;
    }
    const recorded = state.ended.find((e) => e.name === pane.sid) ?? null;
    if (!pane.ended && !recorded) continue; // its own socket reports how it went
    const next = recorded ?? { ...pane.ended, resumable: false };
    if (!pane.ended || !sameEnded(pane.ended, next)) setEnded(pane, next);
  }
}

/** @param {any} pane */
async function resumePane(pane) {
  if (pane.resuming || !pane.ended || pane.ended.resumable === false || pane.closed) return;
  pane.resuming = true;
  pane.banner.disabled = true;
  showBanner(pane, resumingText(pane.ended));
  try {
    await postJson("/api/terminals/resume", { name: pane.sid });
    setEnded(pane, null);
  } catch (err) {
    showBanner(pane, `Could not start it again: ${err.message}. Tap to try again.`);
  } finally {
    pane.resuming = false;
    pane.banner.disabled = false;
  }
}

export function initResume() {
  window.addEventListener(TERMINALS_POLLED_EVENT, syncEnded);
  window.addEventListener(RESUME_REQUEST_EVENT, (event) => {
    if (event instanceof CustomEvent) void resumePane(event.detail.pane);
  });
}
