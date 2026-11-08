// Phone key bar: touch keyboards have no Esc / Ctrl / arrows / Shift+Tab.
import { closestFrom, keysEl, serverDrawer } from "../core/dom.js";
import { state } from "../core/state.js";

const KEYS = {
  esc: "\x1b",
  "ctrl-c": "\x03",
  "ctrl-z": "\x1a",
  tab: "\t",
  "shift-tab": "\x1b[Z",
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  enter: "\r",
};

export function initKeybar() {
  keysEl.addEventListener("pointerdown", (e) => {
    const btn = closestFrom(e, "button[data-k]");
    if (!btn) return;
    e.preventDefault(); // keep terminal focus so the soft keyboard stays up
    const p =
      serverDrawer.open && state.serverFocus?.el.contains(document.activeElement)
        ? state.serverFocus
        : state.activeTab?.focus;
    if (p?.ws?.readyState === WebSocket.OPEN) {
      p.ws.send(JSON.stringify({ type: "input", data: KEYS[btn.dataset.k] }));
    }
  });
}
