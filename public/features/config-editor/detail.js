// The config editor's right-hand side: the form for the selected item (or the General settings).
// Only the selected item's fields exist in the page; validation messages are painted onto them in
// place, so typing is never interrupted by a rebuild.
import { el } from "../../core/dom.js";
import { formatCommand } from "../../lib/command-line.js";
import { displayName } from "../../lib/config-doc.js";
import { advanced, button, errorBlock, field, rowEditor, selectInput, textInput, uid } from "./fields.js";
import { GENERAL } from "./state.js";

/** @param {number} n @param {string} noun */
const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/**
 * @param {ReturnType<typeof import("./state.js").createStore>} store
 * @param {{ onBack: () => void }} hooks
 */
export function createDetail(store, { onBack }) {
  const { mode } = store.s;
  const root = el("section", "ce-detail");
  /** The command an item had before it was switched to a login shell, so switching back restores it. */
  const remembered = new Map();
  let epoch = -1;
  /** @type {Record<string, { setErrors: (messages: string[]) => void }>} */
  let fields = {};
  /** @type {{ root: HTMLElement, setErrors: (messages: string[]) => void } | null} */
  let blockErrors = null;
  /** @type {HTMLDetailsElement | null} */
  let advancedEl = null;
  /** @type {() => void} */
  let repaintItem = () => {};

  /** The heading row; Back only shows when the form is stacked under the list. @param {string} title */
  function head(title) {
    const id = uid("ce-title");
    const row = el("div", "ce-detail-head");
    const back = button("Back", { className: "ce-back", onClick: onBack });
    const heading = el("h3", "ce-detail-title", title);
    heading.id = id;
    heading.tabIndex = -1;
    row.append(back, heading);
    root.setAttribute("aria-labelledby", id);
    return { row, heading };
  }

  function renderGeneral() {
    const { doc } = store.s;
    const { row } = head("General");
    const body = el("div", "ce-detail-body");
    blockErrors = errorBlock();
    const rootField = field({
      label: "Workspace root",
      hint: "The folder shown in the workspace sidebar. “~/” means your home folder.",
      control: (id) => textInput({ id, value: doc.root, mono: true, onInput: (v) => store.setField(doc, "root", v) }),
    });
    fields = { root: rootField };
    body.append(blockErrors.root, rootField.root);
    if (mode.hasDefault) {
      const options = doc.items.map((i) => ({ value: i.id, label: displayName(i) }));
      if (!doc.items.some((i) => i.id === doc.default))
        options.unshift({ value: doc.default, label: "Choose a launcher…" });
      const defaultField = field({
        label: "Default launcher",
        hint: "Used when you open a directory directly.",
        control: (id) => selectInput({ id, value: doc.default, options, onChange: (v) => store.setDefault(v) }),
      });
      fields.default = defaultField;
      body.append(defaultField.root);
    }
    root.replaceChildren(row, body);
  }

  /**
   * The command: a program and argument rows, or (launchers) a login shell, and the "Will run:" line,
   * which the form pins under the scrolling fields so it is always in view.
   * @param {import("../../lib/config-doc.js").Item} item
   */
  function commandSection(item) {
    const set = el("fieldset", "ce-command");
    set.append(el("legend", "ce-legend", "Command"));
    const willRun = el("p", "ce-willrun");
    const cmd = el("code", "ce-willrun-cmd mono");
    willRun.append(el("span", "ce-willrun-label", "Will run:"), " ", cmd);
    const paint = () => {
      const empty = item.command !== null && !item.command[0];
      cmd.className = empty ? "ce-willrun-cmd ce-willrun-empty" : "ce-willrun-cmd mono";
      cmd.textContent = empty ? "Enter a program to see the command" : formatCommand(item.command);
    };

    const program = el("div", "ce-program");
    const buildProgram = () => {
      const args = (item.command ?? []).slice(1).map((value) => ({ value }));
      const sync = () => {
        item.command = [programInput.value, ...args.map((a) => a.value)];
        paint();
        store.edited();
      };
      const programField = field({
        label: "Program",
        hint: "Run directly, not through a shell.",
        control: (id) => textInput({ id, value: item.command?.[0] ?? "", mono: true, onInput: sync }),
      });
      const programInput = /** @type {HTMLInputElement} */ (programField.control);
      fields.command = programField;
      const group = el("div", "ce-field");
      const labelId = uid("ce-args");
      const label = el("span", "ce-label", "Arguments");
      label.id = labelId;
      const rows = rowEditor({
        name: "argument",
        rows: args,
        columns: [{ key: "value", placeholder: "--flag" }],
        reorder: true,
        addLabel: "Add argument",
        onChange: sync,
      });
      rows.root.setAttribute("role", "group");
      rows.root.setAttribute("aria-labelledby", labelId);
      group.append(label, el("p", "ce-hint", "Each row is passed to the program as one argument."), rows.root);
      program.replaceChildren(programField.root, group);
    };

    if (mode.allowShell) {
      const name = uid("ce-kind");
      const choice = el("div", "ce-choice");
      choice.setAttribute("role", "radiogroup");
      choice.setAttribute("aria-label", "Command type");
      for (const [value, text] of [
        ["program", "Run a program"],
        ["shell", "Open a login shell"],
      ]) {
        const label = el("label", "ce-radio");
        const input = el("input", "");
        input.type = "radio";
        input.name = name;
        input.value = value;
        input.checked = (value === "shell") === (item.command === null);
        input.addEventListener("change", () => {
          if (!input.checked) return;
          if (value === "shell") {
            if (item.command) remembered.set(item.key, item.command);
            item.command = null;
            program.hidden = true;
          } else {
            item.command = remembered.get(item.key) ?? [""];
            buildProgram();
            program.hidden = false;
          }
          paint();
          store.edited();
        });
        label.append(input, el("span", "", text));
        choice.append(label);
      }
      set.append(choice);
    }
    if (item.command !== null) buildProgram();
    program.hidden = item.command === null;
    paint();
    set.append(program);
    return { set, willRun };
  }

  /** @param {import("../../lib/config-doc.js").Item} item */
  function advancedSection(item) {
    const idField = field({
      label: "ID",
      hint: "The short name used in the config file and for the default launcher. Lowercase letters, digits, “-” and “_”.",
      control: (id) => textInput({ id, value: item.id, mono: true, onInput: (v) => store.setId(item, v) }),
    });
    const group = el("div", "ce-field");
    const labelId = uid("ce-env");
    const label = el("span", "ce-label", "Environment variables");
    label.id = labelId;
    const errors = errorBlock(uid("ce-env-errors"));
    const rows = rowEditor({
      name: "variable",
      errorsId: errors.root.id,
      rows: item.env,
      columns: [
        { key: "name", suffix: "name", placeholder: "NAME" },
        { key: "value", suffix: "value", placeholder: "value" },
      ],
      reorder: false,
      addLabel: "Add variable",
      onChange() {
        meta.textContent = metaText();
        store.edited();
      },
    });
    rows.root.setAttribute("role", "group");
    rows.root.setAttribute("aria-labelledby", labelId);
    fields.env = {
      setErrors(messages) {
        errors.setErrors(messages);
        rows.setInvalid(messages.length > 0);
      },
    };
    group.append(label, el("p", "ce-hint", "Set for this command only."), errors.root, rows.root);
    fields.id = idField;
    repaintItem = () => {
      const input = idField.control;
      if (input instanceof HTMLInputElement && input.value !== item.id) input.value = item.id;
    };
    const metaText = () => (item.env.length ? count(item.env.length, "variable") : "");
    const section = advanced({
      summary: "Advanced",
      meta: metaText(),
      open: store.s.advancedOpen,
      onToggle: (open) => {
        store.s.advancedOpen = open;
      },
      children: [idField.root, group],
    });
    const meta = /** @type {HTMLElement} */ (section.querySelector(".ce-advanced-meta") ?? el("span", ""));
    advancedEl = section;
    return section;
  }

  /** @param {import("../../lib/config-doc.js").Item} item */
  function renderItem(item) {
    const { row, heading } = head(displayName(item));
    const slot = el("div", "ce-default-slot");
    const paintDefault = () => {
      if (!mode.hasDefault) return;
      if (store.s.doc.default === item.id) slot.replaceChildren(el("span", "ce-default", "★ Default"));
      else {
        slot.replaceChildren(
          button("Make default", {
            onClick() {
              store.setDefault(item.id);
              paintDefault();
              heading.focus();
            },
          }),
        );
      }
    };
    row.append(slot);
    paintDefault();
    blockErrors = errorBlock();
    fields = {};
    const body = el("div", "ce-detail-body");
    const nameField = field({
      label: "Name",
      hint: "Shown in menus. Leave blank to use the ID.",
      control: (id) =>
        textInput({
          id,
          value: item.label,
          onInput(v) {
            store.setLabel(item, v);
            heading.textContent = displayName(item);
            repaintItem();
            paintDefault();
          },
        }),
    });
    fields.label = nameField;
    body.append(blockErrors.root, nameField.root);
    if (mode.itemKeys.includes("path")) {
      const pathField = field({
        label: "Project directory",
        hint: "Relative to the workspace root. Leave blank to use the root itself.",
        control: (id) =>
          textInput({ id, value: item.path, mono: true, onInput: (v) => store.setField(item, "path", v) }),
      });
      fields.path = pathField;
      body.append(pathField.root);
    }
    const { set, willRun } = commandSection(item);
    body.append(set, advancedSection(item));
    root.replaceChildren(row, body, willRun);
  }

  /** Paints the validation messages for what is showing, without rebuilding anything. */
  function paintProblems() {
    const { problems, selected } = store.s;
    const item = store.selectedItem();
    const mine = selected === GENERAL ? problems.general : (problems.items[selected] ?? {});
    for (const [name, f] of Object.entries(fields)) f.setErrors(mine[name] ?? []);
    const block = selected === GENERAL ? (mine.other ?? []) : (mine.item ?? []);
    blockErrors?.setErrors(block);
    if (item && advancedEl && !advancedEl.open && ((mine.id?.length ?? 0) > 0 || (mine.env?.length ?? 0) > 0)) {
      advancedEl.open = true;
    }
  }

  function render() {
    // A wholesale replacement of the document (load, Revert) forgets what an item used to run.
    if (epoch !== store.s.epoch) {
      epoch = store.s.epoch;
      remembered.clear();
    }
    advancedEl = null;
    repaintItem = () => {};
    const item = store.selectedItem();
    if (item) renderItem(item);
    else renderGeneral();
    paintProblems();
  }

  return {
    root,
    render,
    paintProblems,
    /** Moves focus to the form's heading: a stable anchor when the control that had focus went away. */
    focusHeading() {
      const heading = root.querySelector(".ce-detail-title");
      if (heading instanceof HTMLElement) heading.focus();
    },
    /** Moves focus to the first control of the form; `selectText` also selects it, ready to be replaced. */
    focusFirst(selectText = false) {
      const first = root.querySelector("input:not([type=radio]), select");
      if (!(first instanceof HTMLElement)) return;
      first.focus();
      if (selectText && first instanceof HTMLInputElement) first.select();
    },
  };
}
