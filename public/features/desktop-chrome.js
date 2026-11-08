// Desktop (Electron) window chrome: the title-bar area geometry and the app-drawn menu bar.
// Parked here until the window-chrome task replaces it.
export function initDesktopChrome() {
  const windowControlsOverlay = navigator.windowControlsOverlay;
  if (windowControlsOverlay?.getTitlebarAreaRect) {
    const updateTitlebarArea = () => {
      const { x, width, height } = windowControlsOverlay.getTitlebarAreaRect();
      document.documentElement.style.setProperty("--titlebar-area-x", `${x}px`);
      document.documentElement.style.setProperty("--titlebar-area-width", `${width}px`);
      document.documentElement.style.setProperty("--titlebar-area-height", `${height}px`);
    };
    updateTitlebarArea();
    windowControlsOverlay.addEventListener("geometrychange", updateTitlebarArea);
  }
  const desktopMenuNav = document.getElementById("desktopmenubar");
  const desktopMenuApi = window.CockpitDesktop;
  if (
    new URLSearchParams(location.search).get("desktopMenus") === "1" &&
    typeof desktopMenuApi?.popupMenu === "function"
  ) {
    if (!windowControlsOverlay?.getTitlebarAreaRect)
      document.documentElement.style.setProperty("--titlebar-area-height", "32px");
    document.body.classList.add("desktop-menus");
    desktopMenuNav.addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest("button[data-menu]");
      if (!(button instanceof HTMLButtonElement) || !button.dataset.menu) return;
      const rect = button.getBoundingClientRect();
      desktopMenuApi.popupMenu(button.dataset.menu, Math.round(rect.left), Math.round(rect.bottom));
    });
  }
}
