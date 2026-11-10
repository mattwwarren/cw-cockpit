// Launcher menu: one box shared by the tree, the split buttons and the + button.

import { addTabBtn, closestFrom, el, menuEl, reportError, treeList } from "../core/dom.js";
import { state } from "../core/state.js";
import { relDir } from "../core/workspace.js";
import { isServerTerminal, KIND_TMUX } from "../lib/kinds.js";
import { paneKey } from "../lib/layout.js";
import { navigateKey } from "../lib/list-keys.js";
import { openConfigEditor } from "./config-editor/index.js";
import { launch, refreshLaunchers } from "./launch.js";
import { openSession } from "./tabs.js";
import { directoryTerminals, renderTree } from "./tree.js";

let menuCtx = null; // {title, onPick, treePath, returnFocus}

export function closeMenu(restoreFocus = false) {
  if (menuEl.hidden) return;
  const previousPath = state.menuPath;
  menuEl.hidden = true;
  state.menuPath = null;
  menuCtx = null;
  renderTree();
  if (restoreFocus === true && previousPath !== null) {
    const row = [...treeList.querySelectorAll(".noderow")].find((r) => r.getAttribute("data-path") === previousPath);
    const button = row?.querySelector(".more");
    if (button instanceof HTMLElement) button.focus();
  }
}

/**
 * @param {{ title: string, x: number, y: number, onPick: (launcherId: string, returnFocus: () => HTMLElement | null) => void, treePath?: string | null, returnFocus?: () => HTMLElement | null }} spec
 */
export async function showLauncherMenu({ title, x, y, onPick, treePath = null, returnFocus = () => null }) {
  const ctx = { title, onPick, treePath, returnFocus };
  menuCtx = ctx;
  state.menuPath = treePath;
  const draw = () => {
    menuEl.replaceChildren();
    menuEl.append(el("div", "menuhead", title));
    if (treePath !== null && state.launchInfo.shellAccess) {
      menuEl.append(el("div", "section", "Existing terminals"));
      if (!state.terminalsOk) {
        menuEl.append(
          el("div", "menunote", state.terminalsSettled ? "Terminal list unavailable. Retrying…" : "Loading terminals…"),
        );
      } else {
        const sessions = directoryTerminals(treePath);
        if (!sessions.length)
          menuEl.append(el("div", "menunote", "No terminals in this directory or its subdirectories."));
        for (const term of sessions) {
          const button = el("button", "session-action");
          button.type = "button";
          button.setAttribute("role", "menuitem");
          button.dataset.session = term.name;
          button.title = `${term.label} · ${term.dir}`;
          const shown = state.panes.has(paneKey(KIND_TMUX, term.name));
          const text = el("span", "rowtext");
          text.append(el("span", "", `${term.exited ? "View output:" : shown ? "Show" : "Reattach"} ${term.label}`));
          text.append(el("span", "hint", relDir(term.dir) || state.launchRoot));
          button.append(text, el("span", "hint2", term.exited ? "exited" : shown ? "open" : "detached"));
          button.addEventListener("click", () => {
            const live = state.terminals.find((t) => t.name === term.name && !isServerTerminal(t));
            closeMenu();
            if (!state.terminalsOk || !live)
              return reportError(
                "Terminal is no longer available. Open the directory menu again after the next refresh.",
              );
            openSession({
              kind: KIND_TMUX,
              id: live.name,
              label: live.label,
              dir: live.dir,
              dot: live.exited ? "done" : "",
            });
          });
          menuEl.append(button);
        }
      }
      menuEl.append(el("div", "section", "Start new session"));
    }
    if (!state.launchInfo.shellAccess) {
      menuEl.append(el("div", "menunote", "Terminals are disabled while the server is bound to a LAN address."));
    } else {
      if (!state.launchInfo.launchers.length) menuEl.append(el("div", "menunote", "No launchers configured."));
      for (const l of state.launchInfo.launchers) {
        const b = el("button");
        b.type = "button";
        b.setAttribute("role", "menuitem");
        b.disabled = !l.available;
        b.append(
          el("span", "", l.label),
          el("span", "hint2", !l.available ? "not installed" : l.id === state.launchInfo.default ? "default" : ""),
        );
        b.addEventListener("click", () => {
          const restore = ctx.returnFocus;
          closeMenu();
          onPick(l.id, restore);
        });
        menuEl.append(b);
      }
    }
    const edit = el("button", "menuedit");
    edit.type = "button";
    edit.setAttribute("role", "menuitem");
    edit.append(el("span", "", "Edit launchers…"));
    edit.addEventListener("click", () => {
      closeMenu(true);
      openConfigEditor({ mode: "launchers" });
    });
    menuEl.append(edit);
  };
  draw();
  menuEl.hidden = false;
  const w = menuEl.offsetWidth;
  const h = menuEl.offsetHeight;
  menuEl.style.left = `${Math.max(4, Math.min(x, innerWidth - w - 4))}px`;
  menuEl.style.top = `${Math.max(4, Math.min(y, innerHeight - h - 4))}px`;
  renderTree();
  const firstItem = menuEl.querySelector("button:not(:disabled)");
  if (firstItem instanceof HTMLElement) firstItem.focus();
  // pick up config edits made since the page loaded
  const previousLaunchers = JSON.stringify(state.launchInfo);
  refreshLaunchers().then(() => {
    if (menuCtx !== ctx || menuEl.hidden || JSON.stringify(state.launchInfo) === previousLaunchers) return;
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.session : null;
    draw();
    const target = focused
      ? [...menuEl.querySelectorAll("button")].find((b) => b.dataset.session === focused)
      : menuEl.querySelector("button:not(:disabled)");
    if (target instanceof HTMLElement) target.focus();
  });
}

export function showMenu(path, x, y) {
  return showLauncherMenu({
    title: path || state.launchRoot,
    x,
    y,
    treePath: path,
    returnFocus: () =>
      [...treeList.querySelectorAll(".noderow")]
        .find((row) => row.getAttribute("data-path") === path)
        ?.querySelector(".more") ?? null,
    onPick: (launcherId, returnFocus) => launch(path, launcherId, returnFocus),
  });
}

// -- + button: pick a launcher for the focused pane's directory, open in a new tab --
function wireAddTab() {
  addTabBtn.addEventListener("click", () => {
    const path = relDir(state.activeTab?.focus?.dir ?? "") ?? "";
    const rect = addTabBtn.getBoundingClientRect();
    showLauncherMenu({
      title: `new tab · ${path || state.launchRoot}`,
      x: rect.left,
      y: rect.bottom,
      returnFocus: () => addTabBtn,
      onPick: (launcherId, returnFocus) => launch(path, launcherId, returnFocus),
    });
  });
}

export function initMenu() {
  wireAddTab();
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (
        !menuEl.hidden &&
        !(e.target instanceof Node && menuEl.contains(e.target)) &&
        !closestFrom(e, ".more, .splitbtn, #addtab")
      )
        closeMenu();
    },
    true,
  );
  document.addEventListener("keydown", (e) => {
    if (!menuEl.hidden && menuEl.contains(document.activeElement)) {
      const items = [...menuEl.querySelectorAll("button:not(:disabled)")];
      const index = items.indexOf(document.activeElement);
      const next = navigateKey(items.length, index, e.key, { wrap: true });
      const target = next === null ? undefined : items[next];
      if (next !== index && target instanceof HTMLElement) {
        e.preventDefault();
        target.focus();
      }
    }
    if (e.key === "Escape" && !menuEl.hidden) {
      e.preventDefault();
      closeMenu(true);
    }
  });
  addEventListener("blur", () => closeMenu());
  addEventListener("resize", () => closeMenu());
}
