// Desktop (Electron) window chrome: the app-drawn one-row title bar. The menu buttons open the
// native menu, an empty stretch of the row drags the window (and, natively, a double-click on it
// maximizes), and the Minimize / Maximize-Restore / Close buttons on the right replace the
// operating system's. All of it exists only in the desktop window; the browser and phone UI never
// get the "desktop-menus" class. macOS keeps its native traffic lights and menu: its row is only
// the drag region.

import { closestFrom, desktopMenuBar, windowControls, windowMaximizeBtn } from "../core/dom.js";

/** @param {NonNullable<Window["CockpitDesktop"]>} desktop */
function wireWindowControls(desktop) {
  const maximize = windowMaximizeBtn;
  windowControls.addEventListener("click", (event) => {
    const action = closestFrom(event, "button[data-window-action]")?.getAttribute("data-window-action");
    if (action === "minimize" || action === "toggle-maximize" || action === "close") desktop.windowAction(action);
  });
  // The window, not the click, decides the state: a double-click on the drag region or the window
  // manager can maximize too, and main pushes every change (and once at load).
  desktop.onWindowState(({ maximized }) => {
    const label = maximized ? "Restore" : "Maximize";
    maximize.classList.toggle("maximized", maximized);
    maximize.setAttribute("aria-label", label);
    maximize.title = label;
  });
}

export function initDesktopChrome() {
  const desktop = window.CockpitDesktop;
  // macOS: the title row is an empty drag strip under the native traffic lights, so the tabs sit below
  // it and a double-click on it always has room to land. The native menu bar holds the menus.
  if (desktop && /^Mac/.test(navigator.platform)) document.body.classList.add("mac-titlebar");
  if (new URLSearchParams(location.search).get("desktopMenus") !== "1" || typeof desktop?.popupMenu !== "function")
    return;
  document.body.classList.add("desktop-menus");
  desktopMenuBar.addEventListener("click", (event) => {
    const button = closestFrom(event, "button[data-menu]");
    if (!(button instanceof HTMLButtonElement) || !button.dataset.menu) return;
    const rect = button.getBoundingClientRect();
    desktop.popupMenu(button.dataset.menu, Math.round(rect.left), Math.round(rect.bottom));
  });
  wireWindowControls(desktop);
}
