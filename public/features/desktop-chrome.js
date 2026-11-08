// Desktop (Electron) window chrome: the app-drawn one-row title bar. The menu buttons open the
// native menu, an empty stretch of the row drags the window (and, natively, a double-click on it
// maximizes), and the Minimize / Maximize-Restore / Close buttons on the right replace the
// operating system's. All of it exists only in the desktop window; the browser and phone UI never
// get the "desktop-menus" class. macOS keeps its native traffic lights and only needs room for them.

/** @param {NonNullable<Window["CockpitDesktop"]>} desktop */
function wireWindowControls(desktop) {
  const controls = /** @type {HTMLElement} */ (document.getElementById("windowcontrols"));
  const maximize = /** @type {HTMLButtonElement} */ (document.getElementById("windowmaximize"));
  controls.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("button[data-window-action]") : null;
    const action = button?.getAttribute("data-window-action");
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
  if (desktop && /^Mac/.test(navigator.platform)) document.documentElement.classList.add("native-traffic-lights");
  if (new URLSearchParams(location.search).get("desktopMenus") !== "1" || typeof desktop?.popupMenu !== "function")
    return;
  document.body.classList.add("desktop-menus");
  const menuBar = /** @type {HTMLElement} */ (document.getElementById("desktopmenubar"));
  menuBar.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("button[data-menu]");
    if (!(button instanceof HTMLButtonElement) || !button.dataset.menu) return;
    const rect = button.getBoundingClientRect();
    desktop.popupMenu(button.dataset.menu, Math.round(rect.left), Math.round(rect.bottom));
  });
  wireWindowControls(desktop);
}
