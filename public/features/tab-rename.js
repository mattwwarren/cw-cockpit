// Naming a tab: an inline field in place of the tab button. Opened from the tab's menu, by a
// double-click on the tab, or with F2 on the focused tab (a key of that focused control, so it never
// reaches a terminal). This module is outside the import cycle: only app.js, move-menu.js and tab-close.js
// import it.
import { closestFrom, el } from "../core/dom.js";
import { state } from "../core/state.js";
import { cleanTabName, TAB_NAME_MAX } from "../lib/tab-name.js";
import { tabOf } from "./pane-move.js";
import { saveLayout } from "./persistence.js";
import { refreshTab } from "./tabs.js";

const editing = new WeakSet();
const NAME_FIELD = "tabname";

/** Whether an event is in a tab's name field, which keeps its own mouse and menu behaviour. */
export const inTabNameField = (/** @type {Event} */ event) => closestFrom(event, `.${NAME_FIELD}`) !== null;

/** Opens the name field on `tab`. Enter or leaving the field keeps the text; Esc keeps the old name. */
export function startRename(tab) {
  if (editing.has(tab)) return;
  editing.add(tab);
  const before = tab.label.textContent ?? "";
  const input = /** @type {HTMLInputElement} */ (el("input", NAME_FIELD));
  input.type = "text";
  input.value = before;
  input.maxLength = TAB_NAME_MAX;
  input.setAttribute("aria-label", "Tab name");

  let done = false;
  const finish = (/** @type {boolean} */ keep) => {
    if (done) return;
    done = true;
    const hadFocus = document.activeElement === input;
    const next = cleanTabName(input.value);
    input.remove();
    tab.main.hidden = false;
    editing.delete(tab);
    if (keep && (next ?? "") !== before && state.tabList.includes(tab)) {
      tab.name = next;
      refreshTab(tab);
      saveLayout();
    }
    if (hadFocus) tab.main.focus();
  };
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    finish(event.key === "Enter");
  });
  input.addEventListener("blur", () => finish(true));

  tab.main.hidden = true;
  tab.el.insertBefore(input, tab.main);
  input.focus();
  input.select();
}

export function initTabRename() {
  document.addEventListener("dblclick", (event) => {
    const tab = tabOf(closestFrom(event, "#tabs .tab .tabmain")?.closest(".tab"));
    if (tab) startRename(tab);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "F2" || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    const tab = tabOf(closestFrom(event, "#tabs .tab .tabmain")?.closest(".tab"));
    if (!tab) return;
    event.preventDefault();
    startRename(tab);
  });
}
