// The config editor's building blocks: buttons, labelled fields with hint and error text, selects,
// the Advanced disclosure and editable environment-variable rows. Styled by
// styles/config-editor.css; they know nothing about launchers.
import { el } from "../../core/dom.js";
import { envMark } from "./env-mark.js";

let counter = 0;
/** @param {string} prefix */
export const uid = (prefix) => `${prefix}-${++counter}`;

/**
 * @param {string} text  visible label
 * @param {{ onClick?: (event: MouseEvent) => void, className?: string, label?: string, title?: string }} [opts]
 *   label: an accessible name when it differs from the text (it must still contain the text)
 */
export function button(text, { onClick, className = "", label, title } = {}) {
  const b = el("button", `ce-btn ${className}`.trim(), text);
  b.type = "button";
  if (label) b.setAttribute("aria-label", label);
  if (title) b.title = title;
  if (onClick) b.addEventListener("click", onClick);
  return b;
}

/**
 * A single-line text input.
 * @param {{ id?: string, value: string, onInput: (value: string) => void, mono?: boolean, label?: string,
 *   placeholder?: string }} opts  label: an aria-label for an input that has no visible label of its own
 */
export function textInput({ id = uid("ce-in"), value, onInput, mono = false, label, placeholder }) {
  const input = el("input", `ce-input${mono ? " mono" : ""}`);
  input.type = "text";
  input.id = id;
  input.value = value;
  input.autocomplete = "off";
  input.spellcheck = false;
  if (label) input.setAttribute("aria-label", label);
  if (placeholder) input.placeholder = placeholder;
  input.addEventListener("input", () => onInput(input.value));
  return input;
}

/**
 * @param {{ id?: string, value: string, options: { value: string, label: string }[], onChange: (value: string) => void }} opts
 */
export function selectInput({ id = uid("ce-in"), value, options, onChange }) {
  const select = el("select", "ce-input");
  select.id = id;
  for (const option of options) {
    const node = el("option", "", option.label);
    node.value = option.value;
    select.append(node);
  }
  select.value = value;
  select.addEventListener("change", () => onChange(select.value));
  return select;
}

/** @param {HTMLElement} list @param {string[]} messages */
function paintErrors(list, messages) {
  list.replaceChildren(...messages.map((m) => el("li", "ce-error", m)));
}

/**
 * A labelled control with optional hint text and a place for validation errors. Errors are tied to
 * the control with aria-describedby and aria-invalid; `setErrors` updates them without rebuilding.
 * `override`: the environment variable that overrides this setting right now, shown as a marker by the label.
 * @param {{ label: string, hint?: string, control: (id: string) => HTMLElement, override?: { env: string, value: string } }} opts
 * @returns {{ root: HTMLElement, control: HTMLElement, setErrors: (messages: string[]) => void }}
 */
export function field({ label, hint, control, override }) {
  const id = uid("ce-f");
  const root = el("div", "ce-field");
  const labelEl = el("label", "ce-label", label);
  labelEl.htmlFor = id;
  const input = control(id);
  const hintEl = hint ? el("p", "ce-hint", hint) : null;
  if (hintEl) hintEl.id = `${id}-hint`;
  const errorsEl = el("ul", "ce-errors");
  errorsEl.id = `${id}-errors`;
  let top = labelEl;
  if (override) {
    top = el("div", "ce-labelrow");
    top.append(labelEl, envMark({ ...override, id: `${id}-env` }));
  }
  root.append(top, ...(hintEl ? [hintEl] : []), input, errorsEl);

  const describe = (/** @type {boolean} */ invalid) => {
    const ids = [hintEl ? hintEl.id : "", invalid ? errorsEl.id : ""].filter(Boolean);
    if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
    else input.removeAttribute("aria-describedby");
    if (invalid) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  };
  describe(false);
  return {
    root,
    control: input,
    setErrors(messages) {
      paintErrors(errorsEl, messages);
      describe(messages.length > 0);
    },
  };
}

/** Error text for something that is not a single field (the whole item, the whole file). */
export function errorBlock(id = uid("ce-errs")) {
  const root = el("ul", "ce-errors ce-errors-block");
  root.id = id;
  return { root, setErrors: (/** @type {string[]} */ messages) => paintErrors(root, messages) };
}

/**
 * The Advanced disclosure: a native <details>, so it needs no script to open and close.
 * @param {{ summary: string, meta?: string, open: boolean, onToggle: (open: boolean) => void, children: HTMLElement[] }} opts
 */
export function advanced({ summary, meta, open, onToggle, children }) {
  const details = el("details", "ce-advanced");
  details.open = open;
  const head = el("summary", "ce-advanced-summary");
  head.append(el("span", "", summary));
  if (meta) head.append(el("span", "ce-advanced-meta", meta));
  const body = el("div", "ce-advanced-body");
  body.append(...children);
  details.append(head, body);
  details.addEventListener("toggle", () => onToggle(details.open));
  return details;
}

/**
 * Editable rows: a list of rows, each with one or more text inputs and Remove (and, when `reorder`,
 * Move up / Move down) buttons, plus an Add button. `rows` is edited in place.
 * @param {{
 *   name: string, rows: Record<string, string>[], columns: { key: string, suffix?: string, placeholder?: string, mono?: boolean }[],
 *   reorder: boolean, addLabel: string, onChange: () => void, errorsId?: string,
 * }} opts  name: what one row is called ("argument", "variable"); rows are labelled "Argument 1", "Variable 1 name"...
 * @returns {{ root: HTMLElement, focusRow: (index: number) => void, setInvalid: (invalid: boolean) => void }}
 * errorsId (optional): the id of the error list for these rows; every input is described by it, and setInvalid marks them aria-invalid
 */
export function rowEditor({ name, rows, columns, reorder, addLabel, onChange, errorsId }) {
  const root = el("div", "ce-rows");
  let invalid = false;
  const list = el("div", "ce-rowlist");
  const noun = name.charAt(0).toUpperCase() + name.slice(1);
  const add = button(addLabel, { className: "ce-add" });
  root.append(list, add);

  /** @param {number} index */
  const focusRow = (index) => {
    const inputs = list.querySelectorAll(".ce-row")[index]?.querySelectorAll("input");
    (inputs?.[0] ?? add).focus();
  };

  /** @param {number} from @param {number} to */
  const moveRow = (from, to) => {
    const [row] = rows.splice(from, 1);
    if (row) rows.splice(to, 0, row);
  };

  function markInputs() {
    for (const input of list.querySelectorAll("input")) {
      if (errorsId) input.setAttribute("aria-describedby", errorsId);
      if (invalid) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }
  }

  function draw() {
    list.replaceChildren(
      ...rows.map((row, i) => {
        const n = i + 1;
        const line = el("div", "ce-row");
        for (const col of columns) {
          const label = `${noun} ${n}${col.suffix ? ` ${col.suffix}` : ""}`;
          line.append(
            textInput({
              value: row[col.key] ?? "",
              label,
              placeholder: col.placeholder,
              mono: col.mono ?? true,
              onInput(value) {
                row[col.key] = value;
                onChange();
              },
            }),
          );
        }
        const tools = el("div", "ce-rowtools");
        if (reorder) {
          const up = button("↑", { className: "ce-icon", label: `Move ${name} ${n} up`, title: "Move up" });
          up.disabled = i === 0;
          // After a move the row is redrawn and an arrow at the list's edge is disabled; focus the
          // preferred arrow of the moved row if it is enabled, else the other one (never a disabled
          // button, which would drop focus to the body).
          const focusMoved = (/** @type {number} */ index, /** @type {"up" | "down"} */ preferred) => {
            const [moveUp, moveDown] = list.querySelectorAll(".ce-row")[index]?.querySelectorAll(".ce-icon") ?? [];
            const ordered = preferred === "up" ? [moveUp, moveDown] : [moveDown, moveUp];
            ordered.find((b) => b instanceof HTMLButtonElement && !b.disabled)?.focus();
          };
          up.addEventListener("click", () => {
            moveRow(i, i - 1);
            draw();
            onChange();
            focusMoved(i - 1, "up");
          });
          const down = button("↓", { className: "ce-icon", label: `Move ${name} ${n} down`, title: "Move down" });
          down.disabled = i === rows.length - 1;
          down.addEventListener("click", () => {
            moveRow(i, i + 1);
            draw();
            onChange();
            focusMoved(i + 1, "down");
          });
          tools.append(up, down);
        }
        const remove = button("×", { className: "ce-icon ce-remove", label: `Remove ${name} ${n}`, title: "Remove" });
        remove.addEventListener("click", () => {
          rows.splice(i, 1);
          draw();
          onChange();
          focusRow(Math.min(i, rows.length - 1));
        });
        tools.append(remove);
        line.append(tools);
        return line;
      }),
    );
    markInputs();
  }

  add.addEventListener("click", () => {
    rows.push(Object.fromEntries(columns.map((col) => [col.key, ""])));
    draw();
    onChange();
    focusRow(rows.length - 1);
  });
  draw();
  return {
    root,
    focusRow,
    setInvalid(/** @type {boolean} */ value) {
      invalid = value;
      markInputs();
    },
  };
}
