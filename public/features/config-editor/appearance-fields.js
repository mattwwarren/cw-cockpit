// The General item's appearance fields (config.json `appearance`): font, terminal text size, theme.
// Each is a labelled field named by its schema path so a server problem lands on it.

import { DEFAULT_THEME, isTheme } from "../../lib/appearance.js";
import { appearanceText } from "../../lib/config-doc.js";
import { field, selectInput, textInput } from "./fields.js";

const THEME_OPTIONS = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/**
 * @param {ReturnType<typeof import("./state.js").createEditorState>} editor
 * @param {Record<string, { setErrors: (messages: string[]) => void }>} fields  gets the three fields, by path
 * @returns {HTMLElement[]}
 */
export function appearanceFields(editor, fields) {
  const { doc } = editor.s;
  const fontField = field({
    label: "Font",
    hint: editor.s.hints.fontFamily,
    control: (id) =>
      textInput({
        id,
        value: appearanceText(doc, "fontFamily"),
        placeholder: "the bundled font",
        onInput: (v) => editor.setAppearance("fontFamily", v),
      }),
  });
  const sizeField = field({
    label: "Terminal text size",
    hint: editor.s.hints.fontSize,
    control: (id) =>
      textInput({
        id,
        value: appearanceText(doc, "fontSize"),
        placeholder: "15",
        onInput: (v) => editor.setAppearance("fontSize", v),
      }),
  });
  // The file holds only what was set: choosing System removes the key.
  const stored = appearanceText(doc, "theme");
  const themeField = field({
    label: "Theme",
    hint: editor.s.hints.theme,
    control: (id) =>
      selectInput({
        id,
        value: stored || DEFAULT_THEME,
        // A hand-written value that is not a theme stays visible (its problem is shown on the field).
        options: !stored || isTheme(stored) ? THEME_OPTIONS : [{ value: stored, label: stored }, ...THEME_OPTIONS],
        onChange: (v) => editor.setAppearance("theme", v === DEFAULT_THEME ? "" : v),
      }),
  });
  fields["appearance.fontFamily"] = fontField;
  fields["appearance.fontSize"] = sizeField;
  fields["appearance.theme"] = themeField;
  return [themeField.root, fontField.root, sizeField.root];
}
