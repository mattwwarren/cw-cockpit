// The config editor's left-hand side: the General item and one entry per launcher (or server
// command), with Add, Duplicate, Remove and Move up / down. The entries are a single-select
// listbox with a roving tabindex; selection follows focus.
import { el } from "../../core/dom.js";
import { displayName } from "../../lib/config-doc.js";
import { button, uid } from "./fields.js";
import { GENERAL } from "./state.js";

/**
 * @param {ReturnType<typeof import("./state.js").createEditorState>} editor
 * @param {{ onOpenForm: (how: "click" | "key") => void, onAdded: () => void }} hooks
 *   onOpenForm: the operator picked an item to work on (stacked layouts switch to its form);
 *   onAdded: a new item was created and selected (focus its name)
 */
export function createList(editor, { onOpenForm, onAdded }) {
  const { mode } = editor.s;
  const root = el("aside", "ce-list");

  const add = button("Add", { className: "ce-add-btn", onClick: () => toggleMenu() });
  add.setAttribute("aria-haspopup", "menu");
  add.setAttribute("aria-expanded", "false");
  const menu = el("div", "menu ce-menu");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", `Add a ${mode.noun}`);
  menu.hidden = true;
  const addWrap = el("div", "ce-add-wrap");
  addWrap.append(add, menu);
  const duplicate = button("Duplicate", { onClick: () => editor.duplicate() && onAdded() });
  const remove = button("Remove", {
    onClick() {
      editor.requestRemove();
      focusIn(".ce-cancel");
    },
  });
  const toolbar = el("div", "ce-toolbar");
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", `${mode.title} list actions`);
  const confirm = el("div", "ce-confirm-row");
  confirm.setAttribute("role", "group");
  confirm.setAttribute("aria-label", "Confirm removal");
  confirm.hidden = true;

  const listbox = el("div", "ce-listbox");
  listbox.setAttribute("role", "listbox");
  listbox.setAttribute("aria-label", mode.title);
  const note = el("p", "ce-hint ce-list-note");
  const notice = el("p", "ce-notice");
  notice.setAttribute("role", "status");
  const moveUp = button("Move up", { onClick: () => moveSelected(-1) });
  const moveDown = button("Move down", { onClick: () => moveSelected(1) });
  const foot = el("div", "ce-list-foot");
  foot.append(moveUp, moveDown);
  toolbar.append(addWrap, duplicate, remove);
  root.append(toolbar, confirm, listbox, note, notice, foot);

  /** @param {string} selector */
  function focusIn(selector) {
    const target = root.querySelector(selector);
    if (target instanceof HTMLElement) target.focus();
  }

  function focusSelected() {
    const selected = listbox.querySelector('[aria-selected="true"]');
    if (selected instanceof HTMLElement) selected.focus();
  }

  /** Reorders; when the button just used reaches the end of the list it gives way to the other one. @param {number} delta */
  function moveSelected(delta) {
    if (!editor.move(delta)) return;
    const used = delta < 0 ? moveUp : moveDown;
    if (used.disabled) (delta < 0 ? moveDown : moveUp).focus();
  }

  // ---- the Add menu ----
  function closeMenu(returnFocus = true) {
    if (menu.hidden) return false;
    menu.hidden = true;
    add.setAttribute("aria-expanded", "false");
    if (returnFocus) add.focus();
    return true;
  }
  function toggleMenu() {
    if (!menu.hidden) {
      closeMenu();
      return;
    }
    const entries = [
      { label: `Blank ${mode.noun}`, preset: null },
      ...mode.presets.map((preset) => ({ label: preset.menu, preset })),
    ];
    menu.replaceChildren(
      ...entries.map(({ label, preset }) => {
        const item = button(label, {
          className: "ce-menuitem",
          onClick() {
            closeMenu(false);
            editor.add(preset);
            onAdded();
          },
        });
        item.setAttribute("role", "menuitem");
        return item;
      }),
    );
    menu.hidden = false;
    add.setAttribute("aria-expanded", "true");
    menu.querySelector("button")?.focus();
  }
  menu.addEventListener("keydown", (event) => {
    const items = [...menu.querySelectorAll("button")];
    const at = items.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) items[(at + step + items.length) % items.length]?.focus();
    else if (event.key === "Home") items[0]?.focus();
    else if (event.key === "End") items.at(-1)?.focus();
    else return;
    event.preventDefault();
  });
  menu.addEventListener("focusout", (event) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || (!menu.contains(next) && next !== add)) closeMenu(false);
  });

  // ---- the entries ----
  /** @param {{ key: string, name: string, sub: string, isDefault: boolean, flagged: boolean }} entry */
  function option({ key, name, sub, isDefault, flagged }) {
    const selected = editor.s.selected === key;
    const node = el("div", `ce-item${key === GENERAL ? " ce-item-general" : ""}`);
    node.setAttribute("role", "option");
    node.setAttribute("aria-selected", String(selected));
    node.tabIndex = selected ? 0 : -1;
    node.dataset.key = key;
    node.id = uid("ce-opt");
    const line = el("span", "ce-item-line");
    line.append(el("span", "ce-item-name", name));
    if (isDefault) {
      const badge = el("span", "ce-default");
      const star = el("span", "ce-star", "★");
      star.setAttribute("aria-hidden", "true");
      badge.append(star, " default");
      line.append(badge);
    }
    if (flagged) line.append(el("span", "ce-flag", "Problem"));
    node.append(line, el("span", "ce-item-sub mono", sub));
    return node;
  }

  function renderEntries() {
    const { doc, problems } = editor.s;
    const hadFocus = listbox.contains(document.activeElement);
    const flagged = (/** @type {string} */ key) =>
      Object.keys(key === GENERAL ? problems.general : (problems.items[key] ?? {})).length > 0;
    listbox.replaceChildren(
      option({ key: GENERAL, name: "General", sub: doc.root, isDefault: false, flagged: flagged(GENERAL) }),
      ...doc.items.map((item) =>
        option({
          key: item.key,
          name: displayName(item),
          sub: item.command === null ? "login shell" : item.command[0] || "no program yet",
          isDefault: mode.hasDefault && item.id === doc.default,
          flagged: flagged(item.key),
        }),
      ),
    );
    if (hadFocus) focusSelected();
  }

  function renderTools() {
    const { doc, selected, removing } = editor.s;
    const item = editor.selectedItem();
    const index = item ? doc.items.indexOf(item) : -1;
    toolbar.hidden = removing;
    confirm.hidden = !removing;
    if (removing && item) {
      const name = displayName(item);
      confirm.replaceChildren(
        el("span", "ce-confirm-text", `Remove “${name}”?`),
        button("Remove", {
          className: "ce-danger",
          label: `Remove ${name}`,
          onClick() {
            editor.confirmRemove();
            focusSelected();
          },
        }),
        button("Cancel", {
          className: "ce-cancel",
          onClick() {
            editor.cancelRemove();
            remove.focus();
          },
        }),
      );
    }
    const none = selected === GENERAL || !item;
    duplicate.disabled = none;
    const last = mode.minItems > 0 && doc.items.length <= mode.minItems;
    remove.disabled = none || last;
    moveUp.disabled = none || index <= 0;
    moveDown.disabled = none || index >= doc.items.length - 1;
    note.hidden = !(last && mode.minItems > 0);
    note.textContent = last ? `At least one ${mode.noun} is required, so the last one cannot be removed.` : "";
    notice.textContent = editor.s.notice;
    notice.hidden = !editor.s.notice;
    if (!doc.items.length) {
      note.hidden = false;
      note.textContent = `No ${mode.plural} yet. Use Add to create one.`;
    }
  }

  function render() {
    renderEntries();
    renderTools();
  }

  // ---- keyboard and pointer on the entries ----
  listbox.addEventListener("keydown", (event) => {
    const keys = [GENERAL, ...editor.s.doc.items.map((i) => i.key)];
    const at = keys.indexOf(editor.s.selected);
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      editor.move(event.key === "ArrowUp" ? -1 : 1);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    let target = -1;
    if (event.key === "ArrowDown") target = Math.min(at + 1, keys.length - 1);
    else if (event.key === "ArrowUp") target = Math.max(at - 1, 0);
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = keys.length - 1;
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpenForm("key");
      return;
    } else return;
    event.preventDefault();
    const key = keys[target];
    if (key !== undefined) editor.select(key);
  });
  listbox.addEventListener("click", (event) => {
    const node = event.target instanceof Element ? event.target.closest(".ce-item") : null;
    if (!(node instanceof HTMLElement) || !node.dataset.key) return;
    editor.select(node.dataset.key);
    onOpenForm("click");
  });

  return {
    root,
    render,
    focusSelected,
    /** Esc closes an open menu or the removal question first. @returns {boolean} whether it closed one */
    dismiss() {
      if (closeMenu()) return true;
      if (!editor.s.removing) return false;
      editor.cancelRemove();
      remove.focus();
      return true;
    },
  };
}
