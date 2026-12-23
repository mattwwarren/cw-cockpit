import { platformKeys, SHORTCUTS } from "./public/lib/shortcuts.js";

/** @typedef {import('./public/lib/shortcuts.js').MenuName} MenuName */
/** @typedef {import('./public/lib/shortcuts.js').Shortcut} Shortcut */

/** @type {MenuName[]} */
const MENUS = ["File", "Edit", "View", "Terminal", "Window", "Help"];

/** @param {Shortcut[]} shortcuts */
const quitOf = (shortcuts) => /** @type {Shortcut} */ (shortcuts.find((s) => s.id === "quit"));

/**
 * The macOS application menu: the native one while Quit has its default key. The native one always has a
 * Cmd+Q item, so a rebound or unbound Quit needs the same menu written out with our own item.
 * @param {Shortcut[]} shortcuts
 * @param {(shortcut: Shortcut) => import('electron').MenuItemConstructorOptions} itemOf
 * @returns {import('electron').MenuItemConstructorOptions}
 */
function macAppMenu(shortcuts, itemOf) {
  const quit = quitOf(shortcuts);
  if (quit.keys.mac === quitOf(SHORTCUTS).keys.mac) return { role: "appMenu" };
  return {
    label: "cw cockpit",
    submenu: [
      { role: "about" },
      { type: "separator" },
      { role: "services" },
      { type: "separator" },
      { role: "hide" },
      { role: "hideOthers" },
      { role: "unhide" },
      { type: "separator" },
      itemOf(quit),
    ],
  };
}

/**
 * The native menu, generated from the shortcuts the app started with. Keys are handled by main.mjs
 * (scope "main") or by the page (scope "app"), so exactly one path may fire per keypress. On Linux and
 * Windows accelerators are therefore shown but not registered (`registerAccelerator: false`).
 *
 * macOS ignores that option and registers every accelerator it shows. Main-scope keys are safe there:
 * main consumes them first (before-input-event), and they change only with a restart, when this menu is
 * built again. App-scope keys change while the app runs, so a registered one would go on firing after its
 * shortcut was rebound: on macOS those items have no accelerator, and Help lists their keys.
 * @param {{action: (id: string) => void, platform?: string, shortcuts?: Shortcut[]}} options
 * @returns {import('electron').MenuItemConstructorOptions[]}
 */
export function desktopMenu({ action, platform = process.platform, shortcuts = SHORTCUTS }) {
  const mac = platform === "darwin";
  const column = platformKeys(platform);
  /** @param {Shortcut} s @returns {import('electron').MenuItemConstructorOptions} */
  const itemOf = (s) => ({
    id: s.id,
    label: s.label,
    ...(s.keys[column] && !(mac && s.scope === "app")
      ? { accelerator: s.keys[column], registerAccelerator: false }
      : {}),
    click: () => action(s.id),
  });
  /** @param {MenuName} menu @returns {import('electron').MenuItemConstructorOptions[]} */
  const itemsOf = (menu) =>
    shortcuts
      .filter((s) => s.menu === menu)
      // macOS has Quit in the application menu.
      .filter((s) => !(mac && s.id === "quit"))
      .flatMap((s) => [...(s.separatorBefore ? [{ type: /** @type {const} */ ("separator") }] : []), itemOf(s)]);
  return [
    ...(mac ? [macAppMenu(shortcuts, itemOf)] : []),
    ...MENUS.map((menu) => ({
      label: `&${menu}`,
      submenu: [...itemsOf(menu), ...(menu === "Help" ? [{ role: /** @type {const} */ ("about") }] : [])],
    })),
  ];
}
