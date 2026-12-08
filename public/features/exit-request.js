// Desktop only: before the app quits, restarts or closes its window, the main process asks whether
// the page holds unsaved work (exit-guard.mjs): an open config editor with changes asks "Discard
// changes?", and unsaved scratch notes are saved (asking only about one that cannot be).
import { askToDiscardForExit } from "./config-editor/index.js";
import { hasUnsavedNotes, saveNotesForExit } from "./notes.js";

export function initExitRequest() {
  const desktop = window.CockpitDesktop;
  if (typeof desktop?.onCloseRequest !== "function") return;
  desktop.onCloseRequest(async (id) => {
    const asking = askToDiscardForExit();
    if (!asking && !hasUnsavedNotes()) return desktop.closeReply(id, "clear");
    desktop.closeReply(id, "asking"); // main stops its timeout: a save or a person is deciding
    const leave = (!asking || (await asking)) && (await saveNotesForExit());
    desktop.closeReply(id, leave ? "discard" : "keep");
  });
}
