// Records which kind of input came last as `data-input="keyboard" | "pointer"` on <html>, so CSS can
// tell a ring the operator asked for from one a script caused. Chromium cannot: a script that moves
// focus (a tab activation putting the keyboard in a pane) gets :focus-visible whenever the previous
// focus was a terminal's text input, even right after a mouse click, and `focus({ focusVisible })`
// is not implemented there. Nothing is set until the first input, so a keyboard user is never left
// without a ring: only an explicit pointer gesture turns rings off.
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph"]);

export function initInputModality() {
  const set = (/** @type {"keyboard" | "pointer"} */ kind) => {
    document.documentElement.dataset.input = kind;
  };
  window.addEventListener(
    "keydown",
    (event) => {
      if (!MODIFIERS.has(event.key)) set("keyboard");
    },
    true,
  );
  window.addEventListener("pointerdown", () => set("pointer"), true);
}
