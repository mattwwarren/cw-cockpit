// Resuming a terminal that ended with its tmux server (a reboot): its pane stays in the layout with a
// banner, and pressing the banner starts the terminal's launcher again under the same session name
// (a Claude Code terminal resumes its conversation). Only app.js imports this module.
import { postJson } from "../core/api.js";
import { endedText, resumingText } from "../lib/resume.js";
import { connect, onResumeRequest, showBanner } from "./panes.js";

/** @param {any} pane */
async function resumePane(pane) {
  if (pane.resuming || !pane.ended || pane.closed) return;
  const ended = pane.ended;
  pane.resuming = true;
  pane.banner.disabled = true;
  showBanner(pane, resumingText(ended));
  try {
    await postJson("/api/terminals/resume", { name: pane.sid });
    pane.ended = null;
    // A pane in a background tab has no terminal yet: it connects when it is first shown.
    if (pane.mounted && !pane.closed) connect(pane);
  } catch (err) {
    showBanner(pane, `Could not start it again: ${err.message}. Tap to try again.`);
  } finally {
    pane.resuming = false;
    pane.banner.disabled = false;
    if (pane.ended && !pane.banner.textContent?.startsWith("Could not")) showBanner(pane, endedText(ended));
  }
}

export function initResume() {
  onResumeRequest((pane) => void resumePane(pane));
}
