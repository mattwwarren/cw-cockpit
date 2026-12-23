// One shortcut in the editor's Keyboard shortcuts section: its name, a button with its keys that records new
// ones, Reset and Unbind, and what is wrong with it. `paint` updates the row in place, so a check that
// comes back while a key is being recorded, or while a button has focus, disturbs neither.
import { el } from "../../core/dom.js";
import { shortcutName } from "../../lib/keybinding-rows.js";
import { button, errorBlock, uid } from "./fields.js";
import { isCapturing } from "./key-capture.js";

/**
 * @typedef {{
 *   binding: string,       // its keys as a label, or "Not bound"
 *   note: string,          // when the keys apply, "" when at once
 *   problems: string[],
 *   canReset: boolean,
 *   canUnbind: boolean,
 * }} RowView
 */

/**
 * @param {import("../../lib/shortcuts.js").Shortcut} shortcut
 * @param {{ onCapture: (button: HTMLButtonElement) => void, onReset: () => void, onUnbind: () => void }} handlers
 */
export function keybindingRow(shortcut, { onCapture, onReset, onUnbind }) {
  const name = shortcutName(shortcut);
  const title = el("p", "ce-key-name", `${name} `);
  title.append(el("code", "ce-key-id mono", shortcut.id));
  const note = el("p", "ce-hint ce-key-note");
  note.id = uid("ce-key-note");
  const hint = el("p", "ce-hint", "Press a key. Esc cancels.");
  hint.id = uid("ce-key-hint");
  hint.classList.add("ce-key-hint");
  // One cell for both, so recording swaps them without changing the row's height: a row that shrank when a
  // press elsewhere ended the recording would move the control under the pointer and lose the click.
  const line = el("div", "ce-key-line");
  line.append(note, hint);
  const about = el("div", "ce-key-about");
  about.append(title, line);

  const capture = button("", { className: "ce-key-capture", onClick: () => onCapture(capture) });
  /** Runs a change that may disable the button that asked for it, so focus moves to the keys. @param {() => void} change */
  const thenFocus = (change) => () => {
    change();
    capture.focus();
  };
  const reset = button("Reset", { label: `Reset ${name}`, onClick: thenFocus(onReset) });
  const unbind = button("Unbind", { label: `Unbind ${name}`, onClick: thenFocus(onUnbind) });
  const actions = el("div", "ce-key-actions");
  actions.append(capture, reset, unbind);

  const errors = errorBlock(uid("ce-key-errors"));
  const root = el("li", "ce-key");
  root.dataset.id = shortcut.id;
  root.append(about, actions, errors.root);

  return {
    root,
    name,
    /** @param {RowView} view */
    paint({ binding, note: noteText, problems, canReset, canUnbind }) {
      const capturing = isCapturing(capture);
      const shown = capturing ? "Press a key…" : binding;
      // A long binding makes the button wider (or taller) than "Press a key…" does, so it keeps the size it
      // had when the recording started: see the note on `line` above.
      if (!capturing) {
        capture.style.minWidth = "";
        capture.style.minHeight = "";
      } else if (!capture.classList.contains("ce-capturing")) {
        const { width, height } = capture.getBoundingClientRect();
        capture.style.minWidth = `${width}px`;
        capture.style.minHeight = `${height}px`;
      }
      capture.textContent = shown;
      capture.setAttribute("aria-label", `${shown}, change shortcut for ${name}`);
      capture.classList.toggle("ce-capturing", capturing);
      note.textContent = noteText;
      line.classList.toggle("ce-recording", capturing);
      errors.setErrors(problems);
      const described = [noteText && note.id, capturing && hint.id, problems.length > 0 && errors.root.id];
      capture.setAttribute("aria-describedby", described.filter(Boolean).join(" "));
      // A button cannot be aria-invalid; "N problems" looks for this.
      capture.dataset.invalid = String(problems.length > 0);
      reset.disabled = !canReset;
      unbind.disabled = !canUnbind;
    },
  };
}
