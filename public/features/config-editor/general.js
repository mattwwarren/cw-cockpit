// The General form: every setting the schema describes, drawn from the schema (lib/config-schema.js).
// A text input for text and numbers, a select for a choice, in schema order, with the schema's title
// as the label and its description as the hint. Settings it marks `x-advanced` go in a collapsed
// Advanced group at the end. Only what the schema calls a named custom widget (CUSTOM_EDITORS) is
// written by hand, below or in a file of its own. A setting an environment variable overrides carries a marker (env-mark.js).
import { displayName } from "../../lib/config-doc.js";
import { CUSTOM_EDITORS, settingText } from "../../lib/config-schema.js";
import { advanced, field, selectInput, textInput } from "./fields.js";
import { keybindingsTable } from "./keybindings-table.js";
import { lanInterface } from "./lan-interface.js";

/** @typedef {ReturnType<typeof import("./state.js").createEditorState>} Editor */
/** @typedef {Record<string, { setErrors: (messages: string[]) => void }>} FieldMap */

/** @param {Editor} editor @param {import("../../lib/config-schema.js").SettingField} setting */
function settingField(editor, setting) {
  const text = settingText(editor.s.doc, setting);
  const options = setting.options;
  return field({
    label: setting.title,
    hint: setting.description,
    override: editor.s.overrides[setting.path],
    control: (id) => {
      if (!options) {
        return textInput({
          id,
          value: text,
          mono: setting.mono,
          placeholder: setting.placeholder,
          onInput: (v) => editor.setSetting(setting, v),
        });
      }
      // A hand-written value that is not an option stays visible (its problem is shown on the field).
      const shown = text || String(setting.def ?? options[0]?.value ?? "");
      return selectInput({
        id,
        value: shown,
        options: options.some((o) => o.value === shown) ? options : [{ value: shown, label: shown }, ...options],
        onChange: (v) => editor.setSetting(setting, v),
      });
    },
  });
}

/**
 * The default launcher: a choice among the launchers being edited. (`x-editor: "launcher-default"`.)
 * @param {Editor} editor
 */
function launcherDefault(editor) {
  const { doc } = editor.s;
  const options = doc.items.map((i) => ({ value: i.id, label: displayName(i) }));
  if (!doc.items.some((i) => i.id === doc.default))
    options.unshift({ value: doc.default, label: "Choose a launcher…" });
  return field({
    label: "Default launcher",
    hint: editor.s.hints.default,
    control: (id) => selectInput({ id, value: doc.default, options, onChange: (v) => editor.setDefault(v) }),
  });
}

/** @type {Record<keyof typeof CUSTOM_EDITORS, (editor: Editor) => ReturnType<typeof field>>} */
const CUSTOM = {
  "launcher-default": launcherDefault,
  "keybindings-table": keybindingsTable,
  "lan-interface": lanInterface,
};

/**
 * The General form's contents. `fields` gets each field by its schema path, so the server's problems
 * land on them.
 * @param {Editor} editor
 * @param {FieldMap} fields
 * @returns {{ nodes: HTMLElement[], advancedEl: HTMLDetailsElement | null, advancedPaths: string[] }}
 */
export function generalForm(editor, fields) {
  /** @type {HTMLElement[]} */
  const main = [];
  /** @type {HTMLElement[]} */
  const more = [];
  /** @type {string[]} */
  const advancedPaths = [];
  for (const entry of editor.s.layout) {
    if (entry.kind === "field") {
      const made = settingField(editor, entry.field);
      fields[entry.field.path] = made;
      (entry.field.advanced ? more : main).push(made.root);
      if (entry.field.advanced) advancedPaths.push(entry.field.path);
    } else if (entry.kind === "custom") {
      const build = CUSTOM[/** @type {keyof typeof CUSTOM} */ (entry.editor)];
      if (!build) throw new Error(`The schema asks for a widget the editor does not have: ${entry.editor}`);
      const made = build(editor);
      fields[entry.path] = made;
      main.push(made.root);
    }
  }
  if (!more.length) return { nodes: main, advancedEl: null, advancedPaths };
  const overridden = advancedPaths.filter((path) => editor.s.overrides[path]).length;
  const section = advanced({
    summary: "Advanced",
    meta: overridden ? `${overridden} set by the environment` : "",
    open: editor.s.advancedOpen,
    onToggle: (open) => {
      editor.s.advancedOpen = open;
    },
    children: more,
  });
  return { nodes: [...main, section], advancedEl: section, advancedPaths };
}
