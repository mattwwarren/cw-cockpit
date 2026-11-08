// Desktop only: before the app quits, restarts or closes its window, the main process asks whether
// the page holds unsaved work (exit-guard.mjs). The only such work is an open config editor with
// changes: it shows its "Discard changes?" question and the answer decides whether the app leaves.
import { askToDiscardForExit } from "./config-editor/index.js";

export function initExitRequest() {
  const desktop = window.CockpitDesktop;
  if (typeof desktop?.onCloseRequest !== "function") return;
  desktop.onCloseRequest(async (id) => {
    const asking = askToDiscardForExit();
    if (!asking) return desktop.closeReply(id, "clear");
    desktop.closeReply(id, "asking"); // main stops its timeout: a person is deciding
    desktop.closeReply(id, (await asking) ? "discard" : "keep");
  });
}
