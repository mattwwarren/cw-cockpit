// The Keyboard shortcuts section of the General form: every shortcut with the keys in effect, read-only.
// (`x-editor: "keybindings-table"`.) The server resolves the bindings; problems with the file's
// `keybindings` block are listed above the section, so they show while it is collapsed.
import { el } from "../../core/dom.js";
import { acceleratorLabel, plainLabel, SHORTCUTS } from "../../lib/shortcuts.js";
import { advanced, errorBlock } from "./fields.js";

const HOW_TO_CHANGE =
  "Read-only here. To change a shortcut, close this editor, edit keybindings in config.json, then open it again.";

/** @param {import("../../lib/shortcuts.js").Shortcut} shortcut  with the keys in effect */
function keyRow(shortcut) {
  const name = el("dt", "ce-key-name", `${plainLabel(shortcut.label)} `);
  name.append(el("code", "ce-key-id mono", shortcut.id));
  const row = el("div", "ce-key");
  row.append(name, el("dd", "ce-key-keys", acceleratorLabel(shortcut, navigator.platform) || "Not bound"));
  return row;
}

/**
 * @param {ReturnType<typeof import("./state.js").createEditorState>} editor
 * @returns {{ root: HTMLElement, control: HTMLElement, setErrors: (messages: string[]) => void }}
 */
export function keybindingsTable(editor) {
  const { effectiveBindings } = editor.s;
  const rows = el("dl", "ce-keys");
  rows.append(...SHORTCUTS.map((s) => keyRow({ ...s, keys: effectiveBindings[s.id] })));
  const errors = errorBlock();
  const section = advanced({
    summary: "Keyboard shortcuts",
    open: editor.s.keybindingsOpen,
    onToggle: (open) => {
      editor.s.keybindingsOpen = open;
    },
    children: [el("p", "ce-hint", HOW_TO_CHANGE), rows],
  });
  const summary = /** @type {HTMLElement} */ (section.querySelector("summary"));
  const root = el("div", "ce-keybindings");
  root.append(errors.root, section);
  return {
    root,
    control: summary,
    setErrors(messages) {
      errors.setErrors(messages);
      if (messages.length > 0) {
        summary.setAttribute("aria-describedby", errors.root.id);
        summary.dataset.invalid = "true"; // a summary cannot be aria-invalid; "N problems" looks for this
      } else {
        summary.removeAttribute("aria-describedby");
        delete summary.dataset.invalid;
      }
    },
  };
}
