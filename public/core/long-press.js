// Touch long-press, the phone's stand-in for right-click: shared by the workspace tree and the pane
// split buttons so both mean the same thing by "held".

export const LONG_PRESS_MS = 500;

/**
 * Calls `handler(event)` when a touch on `target` is held for LONG_PRESS_MS without being released,
 * cancelled or moved. `event` is the pointerdown that started the press. Mouse and pen never trigger it.
 * @param {HTMLElement} target
 * @param {(event: PointerEvent) => void} handler
 */
export function onLongPress(target, handler) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  target.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch") return;
    timer = setTimeout(() => handler(event), LONG_PRESS_MS);
  });
  for (const type of ["pointerup", "pointercancel", "pointermove"]) {
    target.addEventListener(type, () => clearTimeout(timer));
  }
}
