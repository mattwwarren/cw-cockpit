// What a key press means while the shortcut editor is recording: a pure reading of one keydown. The key is
// named by the same function the dispatcher matches with, so a captured combination is one it will see.
import { formatAccelerator } from "./keybindings.js";
import { eventKey } from "./shortcut-keys.js";

/** Keys that are part of a combination or of an input method, never a combination by themselves. */
const NOT_A_KEY = new Set(
  "Dead Process Unidentified Shift Control Alt Meta AltGraph CapsLock NumLock ScrollLock OS Super Hyper Fn FnLock".split(
    " ",
  ),
);

/**
 * `ignore`: keep recording. `cancel`: Esc. `leave`: Tab, which also moves focus. `unbind`: no key.
 * `set`: this combination, whether or not it may be bound (lib/keybindings.js decides that).
 * @typedef {{kind: "ignore"} | {kind: "cancel"} | {kind: "leave"} | {kind: "unbind"} | {kind: "set", accelerator: string}} Capture
 */

/**
 * @param {import("./shortcut-keys.js").KeyInput & { repeat?: boolean, isComposing?: boolean }} event
 * @param {import("./shortcut-keys.js").Platform} platform
 * @returns {Capture}
 */
export function readCapture(event, platform) {
  const { key, ctrlKey, shiftKey, altKey, metaKey } = event;
  if (event.repeat || event.isComposing || NOT_A_KEY.has(key)) return { kind: "ignore" };
  const chorded = ctrlKey || altKey || metaKey;
  if (key === "Tab" && !chorded) return { kind: "leave" };
  if (!chorded && !shiftKey) {
    if (key === "Escape") return { kind: "cancel" };
    if (key === "Backspace" || key === "Delete") return { kind: "unbind" };
  }
  const parsed = { ctrl: ctrlKey, shift: shiftKey, alt: altKey, meta: metaKey, key: eventKey(event) };
  return { kind: "set", accelerator: formatAccelerator(parsed, platform, key === " " ? "Space" : key) };
}
