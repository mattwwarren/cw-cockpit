import { platformKeys, SHORTCUTS } from "./public/lib/shortcuts.js";

/** @typedef {import('./public/lib/shortcuts.js').MenuName} MenuName */

/** @type {MenuName[]} */
const MENUS = ["File", "Edit", "View", "Terminal", "Window", "Help"];

/**
 * The native menu, generated from the shortcut registry. Accelerators are shown but never
 * registered (`registerAccelerator: false`): keys are handled by main.mjs (scope "main") or by the
 * page (scope "app"), so exactly one path fires per keypress.
 * @param {{action: (id: string) => void, platform?: string}} options
 * @returns {import('electron').MenuItemConstructorOptions[]}
 */
export function desktopMenu({ action, platform = process.platform }) {
  const mac = platform === "darwin";
  const column = platformKeys(platform);
  /** @param {MenuName} menu @returns {import('electron').MenuItemConstructorOptions[]} */
  const itemsOf = (menu) =>
    SHORTCUTS.filter((s) => s.menu === menu)
      // macOS gets Quit from the native application menu.
      .filter((s) => !(mac && s.id === "quit"))
      .flatMap((s) => [
        ...(s.separatorBefore ? [{ type: /** @type {const} */ ("separator") }] : []),
        {
          id: s.id,
          label: s.label,
          ...(s.keys[column] ? { accelerator: s.keys[column], registerAccelerator: false } : {}),
          click: () => action(s.id),
        },
      ]);
  return [
    ...(mac ? [{ role: /** @type {const} */ ("appMenu") }] : []),
    ...MENUS.map((menu) => ({
      label: `&${menu}`,
      submenu: [...itemsOf(menu), ...(menu === "Help" ? [{ role: /** @type {const} */ ("about") }] : [])],
    })),
  ];
}
