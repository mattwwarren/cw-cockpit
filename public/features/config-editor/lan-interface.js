// The network interface LAN access is served on (`x-editor: "lan-interface"`): a choice among this
// computer's live interfaces, or the saved one as text on a page that may not choose. What it shows is
// decided by lanPickerView (lib/lan.js).
import { getPath } from "../../lib/config-schema.js";
import { LAN_INTERFACE_PATH, lanPickerView } from "../../lib/lan.js";
import { field, selectInput, textInput } from "./fields.js";

/** @param {ReturnType<typeof import("./state.js").createEditorState>} editor */
export function lanInterface(editor) {
  const { doc, lanInterfaces, lanManage } = editor.s;
  const view = lanPickerView({
    manage: lanManage,
    interfaces: lanInterfaces,
    saved: getPath(doc.settings, LAN_INTERFACE_PATH),
  });
  return field({
    label: "Network interface",
    hint: view.hint,
    control: (id) => {
      const { options } = view;
      if (!options) {
        const input = textInput({ id, value: view.value, onInput: () => {} });
        input.readOnly = true;
        return input;
      }
      return selectInput({
        id,
        value: view.value,
        options,
        onChange: (value) =>
          editor.setCustom(LAN_INTERFACE_PATH, options.find((option) => option.value === value)?.choice),
      });
    },
  });
}
