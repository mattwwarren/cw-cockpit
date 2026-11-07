/**
 * @param {{action: (name: string) => void, shortcuts: () => void, platform?: string}} options
 * @returns {import('electron').MenuItemConstructorOptions[]}
 */
export function desktopMenu({ action, shortcuts, platform = process.platform }) {
  const mac = platform === "darwin";
  /** @param {string} label @param {string} accelerator @param {string} name */
  const command = (label, accelerator, name) => ({ label, accelerator, click: () => action(name) });
  /** @type {import('electron').MenuItemConstructorOptions[]} */
  const editing = [
    { role: "undo", accelerator: mac ? "Command+Z" : "Control+Shift+Z" },
    { role: "redo", accelerator: mac ? "Command+Shift+Z" : "Control+Shift+Y" },
    { type: "separator" },
    { role: "cut", accelerator: mac ? "Command+X" : "Control+Shift+X" },
    command("&Copy", mac ? "Command+C" : "Control+Shift+C", "copy"),
    { role: "paste", accelerator: mac ? "Command+V" : "Control+Shift+V" },
    { role: "selectAll", accelerator: mac ? "Command+A" : "Control+Shift+A" },
  ];
  return [
    ...(mac ? [{ role: /** @type {const} */ ("appMenu") }] : []),
    {
      label: "&File",
      submenu: [
        command("New &Tab…", "CommandOrControl+Shift+T", "new-tab"),
        command("&Close Tab (Detach)", "CommandOrControl+Shift+W", "close-tab"),
        { type: "separator" },
        command("Edit &Launchers…", "CommandOrControl+,", "edit-launchers"),
        command("Edit &Server Commands…", "CommandOrControl+Shift+,", "edit-servers"),
        { type: "separator" },
        ...(mac ? [] : [{ role: /** @type {const} */ ("quit"), accelerator: "Control+Q" }]),
      ],
    },
    { label: "&Edit", submenu: editing },
    {
      label: "&View",
      submenu: [
        command("Toggle &Workspace", "CommandOrControl+Shift+B", "toggle-workspace"),
        command("Toggle &Servers", "CommandOrControl+Shift+J", "toggle-servers"),
        { type: "separator" },
        { role: "reload", accelerator: "CommandOrControl+Shift+R" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        { role: "toggleDevTools" },
      ],
    },
    {
      label: "&Terminal",
      submenu: [
        command("Split &Right", "CommandOrControl+Shift+D", "split-right"),
        command("Split &Down", "CommandOrControl+Shift+E", "split-down"),
        command("&Close Pane (Detach)", "CommandOrControl+Alt+W", "close-pane"),
        { type: "separator" },
        command("&Start Server…", "CommandOrControl+Alt+S", "start-server"),
      ],
    },
    {
      label: "&Window",
      submenu: [
        command("&Next Tab", "Control+PageDown", "next-tab"),
        command("&Previous Tab", "Control+PageUp", "previous-tab"),
        { type: "separator" },
        { role: "minimize" },
        { role: "close", label: "Close Window", accelerator: mac ? "Command+W" : "Alt+F4" },
      ],
    },
    { label: "&Help", submenu: [{ label: "Keyboard &Shortcuts", click: shortcuts }, { role: "about" }] },
  ];
}
