// DOM helpers and the page's fixed elements. Module scripts run after the document is parsed, so
// the lookups below always find their element.
const byId = (id) => document.getElementById(id);

export const listEl = byId("list");
export const tabsEl = byId("tabs");
export const panesEl = byId("panes");
export const emptyEl = byId("empty");
export const errEl = byId("err");
export const cwStatusEl = byId("cwstatus");
export const countEl = byId("count");
export const treeList = byId("treelist");
const treeMsg = byId("treemsg");
const restoreNoticeText = byId("restorenotice-text");
const restoreNoticeDismiss = byId("restorenotice-dismiss");
export const menuEl = byId("menu");
export const addTabBtn = byId("addtab");
export const tabsLeftBtn = /** @type {HTMLButtonElement} */ (byId("tabs-left"));
export const tabsRightBtn = /** @type {HTMLButtonElement} */ (byId("tabs-right"));
export const keysEl = byId("keys");
// Server views share the existing PTY implementation but stay outside the work tabs.
export const serverDrawer = /** @type {HTMLDetailsElement} */ (byId("servers"));
export const serverTabs = byId("servertabs");
export const serverTabList = byId("servertablist");
export const serverViews = byId("serverviews");
export const serverMessage = byId("servermessage");
export const lanStatus = byId("lanstatus");
export const lanStatusText = byId("lanstatus-text");
export const lanCopy = byId("lancopy");
export const lanOff = byId("lanoff");
export const serverStart = /** @type {HTMLSelectElement} */ (byId("servernew"));
export const serverConfigBtn = /** @type {HTMLButtonElement} */ (byId("serverconfig"));
export const treeCollapseBtn = /** @type {HTMLButtonElement} */ (byId("treecollapse"));
export const treeOpenBtn = /** @type {HTMLButtonElement} */ (byId("treeopen"));
export const treeConfigBtn = /** @type {HTMLButtonElement} */ (byId("treeconfig"));
// The desktop window's app-drawn title row (features/desktop-chrome.js).
export const desktopMenuBar = byId("desktopmenubar");
export const windowControls = byId("windowcontrols");
export const windowMaximizeBtn = /** @type {HTMLButtonElement} */ (byId("windowmaximize"));
export const xtermCssLink = byId("xtermcss");

/**
 * A pane header's icon button: the same markup the terminal header's buttons use.
 * @param {string} cls
 * @param {string} aria
 * @param {string} title
 * @param {Node | string} content
 */
export function paneButton(cls, aria, title, content) {
  const b = el("button", `iconbtn pbtn ${cls}`);
  b.type = "button";
  b.setAttribute("aria-label", aria);
  b.title = title;
  b.append(content);
  return b;
}

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/**
 * One tab: a box holding the tab button (status dot and label) with its close button beside it
 * (a tablist may contain only tabs, so the close button is a sibling, see ownTabs). Used by the work
 * tabs and the Servers drawer's tabs; the caller wires clicks and adds the box to its strip.
 * @param {{ id: string, dotClass?: string, label?: string }} opts  `id` is what ownTabs lists
 */
export function tabBox({ id, dotClass = "dot", label }) {
  const box = el("div", "tab");
  const main = el("button", "tabmain");
  main.type = "button";
  main.id = id;
  main.setAttribute("role", "tab");
  const dot = el("span", dotClass);
  const labelEl = el("span", "", label);
  main.append(dot, labelEl);
  const close = el("button", "iconbtn iconbtn-close x", "×");
  close.type = "button";
  box.append(main, close);
  return { box, main, dot, label: labelEl, close };
}

/**
 * Makes `list` (an empty element, role=tablist) the tablist of `tabs`. The tab buttons live in
 * boxes next to their close buttons, and a tablist may contain nothing but tabs, so the tabs are
 * attached with aria-owns instead of by nesting. Each tab needs an id.
 * @param {HTMLElement} list
 * @param {HTMLElement[]} tabs
 * @param {boolean} [visible]  false hides the list too (a folded group has no visible tabs)
 */
export function ownTabs(list, tabs, visible = true) {
  list.setAttribute("aria-owns", tabs.map((tab) => tab.id).join(" "));
  list.hidden = !visible || tabs.length === 0;
}

/** Puts the keyboard in a pane's content. A terminal that is not mounted yet takes it on mount. */
export function focusBody(pane) {
  if (pane.mounted) pane.term.focus();
  else pane.focusContent?.();
}

// event.target is an EventTarget; narrow it to the nearest matching HTMLElement.
/**
 * @param {Event} e
 * @param {string} selector
 * @returns {HTMLElement | null}
 */
export const closestFrom = (e, selector) => {
  const found = e.target instanceof Element ? e.target.closest(selector) : null;
  return found instanceof HTMLElement ? found : null;
};

export function icon(direction) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [k, v] of Object.entries({
    viewBox: "0 0 16 16",
    width: "14",
    height: "14",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.5",
    "aria-hidden": "true",
  }))
    svg.setAttribute(k, v);
  const box = document.createElementNS(ns, "rect");
  for (const [k, v] of Object.entries({ x: "1.75", y: "1.75", width: "12.5", height: "12.5" })) box.setAttribute(k, v);
  const line = document.createElementNS(ns, "path");
  line.setAttribute("d", direction === "row" ? "M8 2v12" : "M2 8h12");
  svg.append(box, line);
  return svg;
}

export function setTreeMsg(text, bad = false) {
  treeMsg.textContent = text;
  treeMsg.className = bad ? "bad" : "";
}

/** The body class that hides the workspace tree (styles/tree.css and base.css select on it too). */
export const TREE_COLLAPSED_CLASS = "tree-collapsed";
export const isTreeCollapsed = () => document.body.classList.contains(TREE_COLLAPSED_CLASS);

// Launch errors go where the tree reports them; if the tree is collapsed the
// rail's error line shows them too (it clears on the next agents poll).
export function reportError(message) {
  setTreeMsg(message, true);
  if (isTreeCollapsed()) errEl.textContent = message;
}

/**
 * Says why saved panes did not come back, at the top of the sidebar (tree open or collapsed). Unlike
 * reportError's lines, which polls and launches overwrite, it stays until the operator dismisses it.
 * @param {string} message
 */
export function showRestoreNotice(message) {
  restoreNoticeText.textContent = message;
  restoreNoticeDismiss.hidden = false;
  restoreNoticeDismiss.onclick = () => {
    restoreNoticeText.textContent = "";
    restoreNoticeDismiss.hidden = true;
    (isTreeCollapsed() ? treeOpenBtn : treeConfigBtn).focus(); // the next sidebar control
  };
}
