// Recording a key on a button: from startCapture until a combination, Esc, Tab, or the button losing focus.
// One at a time. Meanwhile both key dispatchers stand aside: the page's (state.capturing, keyboard.js) and
// main's (setCaptureActive, desktop-capture.mjs), so Ctrl+Q is a key to record and not a way out. Focus never
// moves here. What a key means is lib/key-capture.js.
import { state } from "../../core/state.js";
import { readCapture } from "../../lib/key-capture.js";

/** How a recording ended. @typedef {Exclude<import("../../lib/key-capture.js").Capture, { kind: "ignore" }>} Outcome */

/** @type {{ button: HTMLElement, end: (outcome: Outcome) => void } | null} */
let active = null;

/** @param {boolean} on */
function setCapturing(on) {
  state.capturing = on;
  window.CockpitDesktop?.setCaptureActive(on); // absent in a browser, where no other process takes keys
}

/** Whether this button is recording now. @param {HTMLElement} button */
export const isCapturing = (button) => active?.button === button;

/** Ends a recording without a key, if there is one. */
export const cancelCapture = () => active?.end({ kind: "cancel" });

/**
 * @param {HTMLElement} button
 * @param {{ platform: import("../../lib/shortcut-keys.js").Platform, onEnd: (outcome: Outcome) => void }} options
 */
export function startCapture(button, { platform, onEnd }) {
  if (isCapturing(button)) return;
  cancelCapture();
  button.focus(); // Safari does not focus a clicked button

  /** @param {KeyboardEvent} event */
  const onKey = (event) => {
    const outcome = readCapture(event, platform);
    if (outcome.kind !== "leave") {
      // Not the dialog's either: Esc would close it and Ctrl+S would save.
      event.preventDefault();
      event.stopPropagation();
    }
    if (outcome.kind !== "ignore") end(outcome);
  };
  /** @param {PointerEvent} event */
  const onPointer = (event) => {
    if (event.target instanceof Node && !button.contains(event.target)) cancelCapture();
  };
  /** @param {Outcome} outcome */
  const end = (outcome) => {
    active = null;
    button.removeEventListener("keydown", onKey);
    button.removeEventListener("blur", cancelCapture);
    document.removeEventListener("pointerdown", onPointer, true);
    setCapturing(false);
    onEnd(outcome);
  };

  active = { button, end };
  setCapturing(true);
  button.addEventListener("keydown", onKey);
  button.addEventListener("blur", cancelCapture); // also when the whole window loses focus
  document.addEventListener("pointerdown", onPointer, true);
}
