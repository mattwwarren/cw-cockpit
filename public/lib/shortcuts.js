// The one shortcut registry. The Electron menu, the main-process key handler, the in-page
// dispatcher, the terminal key pass-through and the Help text are all generated from SHORTCUTS, so
// they cannot drift. Pure data and helpers: no DOM, imports only ./shortcut-keys.js (the Electron main process
// imports this file too, under tsc --strict).
//
// Rule: a registered shortcut always beats the terminal; anything not registered always reaches it.
// Never register a protected terminal key (violatesProtectedKeys; the unit test enforces it).

/**
 * @typedef {{linux: string, mac: string}} Keys  Electron accelerator syntax ("Control+Tab"); "" = unbound
 * @typedef {"File"|"Edit"|"View"|"Terminal"|"Window"|"Help"} MenuName
 * @typedef {{
 *   id: string,
 *   label: string,                // menu label; "&" marks the mnemonic letter
 *   menu: MenuName | null,        // the menu it appears in, null = shortcut only
 *   keys: Keys,                   // the primary binding: shown in the menu and in Help
 *   alternates?: {linux?: string[], mac?: string[]},  // extra bindings for the same action; never shown
 *   scope: "app" | "main",        // "main" = handled in the Electron main process (works even if the page is wedged)
 *   repeat?: boolean,             // key auto-repeat re-runs it (tab cycling, zoom)
 *   alias?: string,               // id of the shortcut whose Help line this one joins
 *   separatorBefore?: boolean,    // menu separator above this item
 * }} Shortcut
 * @typedef {{keys: Keys, alternates?: Shortcut["alternates"]}} MainBinding  every key of a main-scope shortcut
 * @typedef {import("./shortcut-keys.js").KeyInput} KeyInput
 * @typedef {import("./shortcut-keys.js").Platform} Platform
 * @typedef {import("./shortcut-keys.js").Parsed} Parsed
 */

import { bindingsOf, eventKey, parseAccelerator, platformKeys } from "./shortcut-keys.js";

export {
  bindingsOf,
  PROTECTED_TERMINAL_KEYS,
  parseAccelerator,
  platformKeys,
  violatesProtectedKeys,
} from "./shortcut-keys.js";

/** @type {(linux: string, mac?: string) => Keys} */
const keys = (linux, mac = linux.replace("Control", "Command")) => ({ linux, mac });
/** @type {Keys} */
const unbound = { linux: "", mac: "" };

/** @type {Shortcut[]} */
export const SHORTCUTS = [
  { id: "new-tab", label: "New &Tab…", menu: "File", keys: keys("Control+Shift+T"), scope: "app" },
  { id: "new-note", label: "New Scratch &Note", menu: "File", keys: keys("Control+Shift+N"), scope: "app" },
  { id: "open-file", label: "&Open File…", menu: "File", keys: keys("Control+Alt+O", "Command+O"), scope: "app" },
  { id: "show-squad-board", label: "Show squad board", menu: "View", keys: keys("Control+Shift+O"), scope: "app" },
  { id: "close-tab", label: "&Close Tab", menu: "File", keys: keys("Control+Shift+W"), scope: "app" },
  {
    id: "edit-launchers",
    label: "Edit &Launchers…",
    menu: "File",
    keys: keys("Control+,"),
    scope: "app",
    separatorBefore: true,
  },
  { id: "edit-servers", label: "Edit &Server Commands…", menu: "File", keys: keys("Control+Shift+,"), scope: "app" },
  {
    id: "restart",
    label: "&Restart Cockpit",
    menu: "File",
    keys: keys("Control+Alt+R"),
    scope: "main",
    separatorBefore: true,
  },
  { id: "quit", label: "&Quit", menu: "File", keys: keys("Control+Q"), scope: "main" },

  { id: "undo", label: "&Undo", menu: "Edit", keys: keys("Control+Shift+Z", "Command+Z"), scope: "main" },
  { id: "redo", label: "&Redo", menu: "Edit", keys: keys("Control+Shift+Y", "Command+Shift+Z"), scope: "main" },
  {
    id: "cut",
    label: "Cu&t",
    menu: "Edit",
    keys: keys("Control+Shift+X", "Command+X"),
    scope: "main",
    separatorBefore: true,
  },
  { id: "copy", label: "&Copy", menu: "Edit", keys: keys("Control+Shift+C", "Command+C"), scope: "app" },
  { id: "paste", label: "&Paste", menu: "Edit", keys: keys("Control+Shift+V", "Command+V"), scope: "main" },
  { id: "select-all", label: "Select &All", menu: "Edit", keys: keys("Control+Shift+A", "Command+A"), scope: "main" },

  { id: "toggle-workspace", label: "Toggle &Workspace", menu: "View", keys: keys("Control+Shift+B"), scope: "app" },
  { id: "toggle-servers", label: "Toggle &Servers", menu: "View", keys: keys("Control+Shift+J"), scope: "app" },
  {
    id: "reload",
    label: "&Reload",
    menu: "View",
    keys: keys("Control+Shift+R"),
    scope: "main",
    separatorBefore: true,
  },
  { id: "zoom-reset", label: "Actual &Size", menu: "View", keys: keys("Control+0"), scope: "main" },
  {
    id: "zoom-in",
    label: "Zoom &In",
    menu: "View",
    keys: keys("Control+="),
    // Ctrl++ is Shift+= on a US layout; "Plus" is the unshifted + key (other layouts) and the numpad's.
    alternates: { linux: ["Control+Shift+=", "Control+Plus"], mac: ["Command+Shift+=", "Command+Plus"] },
    scope: "main",
    repeat: true,
  },
  // The numpad's - and 0 report the same key as the main row's, so Ctrl+- and Ctrl+0 cover both.
  { id: "zoom-out", label: "Zoom &Out", menu: "View", keys: keys("Control+-"), scope: "main", repeat: true },
  {
    id: "fullscreen",
    label: "Toggle &Full Screen",
    menu: "View",
    keys: keys("F11", "Control+Command+F"),
    scope: "main",
    separatorBefore: true,
  },
  {
    id: "devtools",
    label: "Toggle &Developer Tools",
    menu: "View",
    keys: keys("Control+Shift+I", "Command+Alt+I"),
    scope: "main",
  },

  { id: "split-right", label: "Split &Right", menu: "Terminal", keys: keys("Control+Shift+D"), scope: "app" },
  { id: "split-down", label: "Split &Down", menu: "Terminal", keys: keys("Control+Shift+E"), scope: "app" },
  { id: "close-pane", label: "&Close Pane (Detach)", menu: "Terminal", keys: keys("Control+Alt+W"), scope: "app" },
  {
    id: "start-server",
    label: "&Start Server…",
    menu: "Terminal",
    keys: keys("Control+Alt+S"),
    scope: "app",
    separatorBefore: true,
  },

  {
    id: "next-tab",
    label: "&Next Tab",
    menu: "Window",
    keys: keys("Control+Tab", "Control+Tab"),
    scope: "app",
    repeat: true,
  },
  {
    id: "previous-tab",
    label: "&Previous Tab",
    menu: "Window",
    keys: keys("Control+Shift+Tab", "Control+Shift+Tab"),
    scope: "app",
    repeat: true,
  },
  {
    id: "next-tab-alt",
    label: "Next Tab",
    menu: null,
    keys: keys("Control+PageDown", "Control+PageDown"),
    scope: "app",
    repeat: true,
    alias: "next-tab",
  },
  {
    id: "previous-tab-alt",
    label: "Previous Tab",
    menu: null,
    keys: keys("Control+PageUp", "Control+PageUp"),
    scope: "app",
    repeat: true,
    alias: "previous-tab",
  },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map(
    (n) =>
      /** @type {Shortcut} */ ({
        id: `goto-tab-${n}`,
        label: n === 1 ? "Go to Tab 1…8" : `Go to Tab ${n}`,
        menu: null,
        keys: keys(`Control+${n}`),
        scope: "app",
        ...(n === 1 ? {} : { alias: "goto-tab-1" }),
      }),
  ),
  { id: "goto-last-tab", label: "Go to Last Tab", menu: null, keys: keys("Control+9"), scope: "app" },
  { id: "minimize", label: "&Minimize", menu: "Window", keys: unbound, scope: "main", separatorBefore: true },
  {
    id: "close-window",
    label: "Close &Window",
    menu: "Window",
    keys: { linux: "", mac: "Command+W" },
    scope: "main",
  },

  { id: "show-shortcuts", label: "Keyboard &Shortcuts", menu: "Help", keys: unbound, scope: "main" },
];

/**
 * The registry with the main-scope keys the Electron main process runs: the ones it read at startup.
 * An id absent from `bindings` keeps its default.
 * @param {Record<string, MainBinding>} [bindings]  shortcut id -> keys (`mainBindingsById` in keybindings.js)
 * @returns {Shortcut[]}
 */
export function withMainKeys(bindings = {}) {
  return SHORTCUTS.map((s) => {
    const binding = s.scope === "main" ? bindings[s.id] : undefined;
    if (!binding) return s;
    const { alternates, ...rest } = s; // a binding without alternates has none
    return { ...rest, ...binding };
  });
}

/** An accelerator as a comparable chord, whatever its spelling. @param {string} accelerator */
const chordOf = (accelerator) => JSON.stringify(parseAccelerator(accelerator));

/**
 * `base` with the app-scope keys in effect. Its main-scope shortcuts are untouched: they change only when
 * the app restarts. Until then main consumes their keys first, so an app shortcut that was given one of
 * them has no key. An id absent from `bindings` keeps its key from `base`.
 * @param {Record<string, Keys>} [bindings]  shortcut id -> keys (`keysById` in keybindings.js)
 * @param {Shortcut[]} [base]  the table with main's keys (`withMainKeys`); the registry when omitted
 * @returns {Shortcut[]}
 */
export function withAppKeys(bindings = {}, base = SHORTCUTS) {
  const main = base.filter((s) => s.scope === "main");
  const owned = {
    linux: new Set(main.flatMap((s) => bindingsOf(s, "linux").map(chordOf))),
    mac: new Set(main.flatMap((s) => bindingsOf(s, "mac").map(chordOf))),
  };
  return base.map((s) => {
    if (s.scope !== "app") return s;
    const wanted = bindings[s.id] ?? s.keys;
    const linux = owned.linux.has(chordOf(wanted.linux)) ? "" : wanted.linux;
    const mac = owned.mac.has(chordOf(wanted.mac)) ? "" : wanted.mac;
    return { ...s, keys: linux === wanted.linux && mac === wanted.mac ? wanted : { linux, mac } };
  });
}

/** @typedef {[Shortcut, Record<Platform, Parsed[]>][]} ParsedList */
/** Parsed bindings per shortcut list, so a key press does not parse them again. @type {WeakMap<Shortcut[], ParsedList>} */
const PARSED = new WeakMap();

/** @param {Shortcut[]} shortcuts @returns {ParsedList} */
function parsedBindings(shortcuts) {
  const known = PARSED.get(shortcuts);
  if (known) return known;
  /** @type {ParsedList} */
  const parsed = shortcuts.map((s) => [
    s,
    {
      linux: bindingsOf(s, "linux").map((a) => /** @type {Parsed} */ (parseAccelerator(a))),
      mac: bindingsOf(s, "mac").map((a) => /** @type {Parsed} */ (parseAccelerator(a))),
    },
  ]);
  PARSED.set(shortcuts, parsed);
  return parsed;
}

/**
 * The registered shortcut a keyboard event triggers, or null (the key belongs to the terminal).
 * @param {KeyInput} event
 * @param {string} platform  "linux" | "mac" | process.platform | navigator.platform
 * @param {Shortcut[]} [shortcuts]  the shortcuts in effect; the registry's defaults when omitted
 * @returns {Shortcut | null}
 */
export function matchShortcut(event, platform, shortcuts = SHORTCUTS) {
  const column = platformKeys(platform);
  const key = eventKey(event);
  for (const [shortcut, byPlatform] of parsedBindings(shortcuts)) {
    const hit = byPlatform[column].some(
      (p) =>
        p.key === key &&
        p.ctrl === event.ctrlKey &&
        p.shift === event.shiftKey &&
        p.alt === event.altKey &&
        p.meta === event.metaKey,
    );
    if (hit) return shortcut;
  }
  return null;
}

/**
 * Adapts an Electron `before-input-event` input to a KeyInput.
 * @param {{key: string, code: string, control: boolean, shift: boolean, alt: boolean, meta: boolean}} input
 * @returns {KeyInput}
 */
export function fromElectronInput(input) {
  return {
    key: input.key,
    code: input.code,
    ctrlKey: input.control,
    shiftKey: input.shift,
    altKey: input.alt,
    metaKey: input.meta,
  };
}

/**
 * Human text for a shortcut's keys, or "" when unbound on the platform.
 * @param {Pick<Shortcut, "keys">} shortcut
 * @param {string} platform
 */
export function acceleratorLabel(shortcut, platform) {
  const column = platformKeys(platform);
  const accelerator = shortcut.keys[column];
  if (!accelerator) return "";
  return accelerator
    .split("+")
    .map((part) => {
      if (part === "Control") return "Ctrl";
      if (part === "Command") return "Cmd";
      if (part === "Alt" && column === "mac") return "Option";
      return part;
    })
    .join("+");
}

/**
 * The Help text: one "Label — keys" line per bound shortcut, by menu. Shows each shortcut's
 * primary binding only; `alias` entries join their base shortcut's line, long runs abbreviate.
 * @param {string} platform
 * @param {Shortcut[]} [shortcuts]  the shortcuts in effect; the registry's defaults when omitted
 */
export function shortcutHelpText(platform, shortcuts = SHORTCUTS) {
  /** One line per shortcut that has a key, its own or an alias's. @param {Shortcut[]} group */
  const linesOf = (group) =>
    group.flatMap((s) => {
      const keysText = helpKeys(s, platform, shortcuts);
      return keysText ? [`${plainLabel(s.label)} — ${keysText}`] : [];
    });
  /** @type {string[]} */
  const sections = [];
  /** @type {MenuName[]} */
  const menus = ["File", "Edit", "View", "Terminal", "Window"];
  for (const menu of menus) {
    const lines = linesOf(shortcuts.filter((s) => s.menu === menu));
    const hidden = menu === "Window" ? linesOf(shortcuts.filter((s) => s.menu === null && !s.alias)) : [];
    sections.push([menu, ...lines, ...hidden].join("\n"));
  }
  sections.push(
    "Next/Previous Tab cycle the Servers drawer's tabs while focus is inside the drawer. In the launcher and server editor, Ctrl+S saves.",
    "Shift+Enter enters a new line in a terminal program that supports one, as Alt+Enter does. F2 renames the focused tab.",
    "Other terminal keys (Ctrl+C interrupt, Ctrl+Z suspend, Ctrl+R history search, Esc, Tab, arrows) always go to the terminal. Closing a tab ends its terminals and asks first if something is running; closing a pane or quitting leaves them running.",
  );
  return sections.join("\n\n");
}

/** A label without its "&" mnemonic marker. @param {string} label */
export const plainLabel = (label) => label.replaceAll("&", "");

/**
 * The keys of a shortcut and its aliases, "" when none is bound. A long run ("Ctrl+1…Ctrl+8")
 * abbreviates only while every member has its default key; otherwise the ends would not imply the rest.
 * @param {Shortcut} shortcut
 * @param {string} platform
 * @param {Shortcut[]} shortcuts
 */
function helpKeys(shortcut, platform, shortcuts) {
  const column = platformKeys(platform);
  const members = [shortcut, ...shortcuts.filter((s) => s.alias === shortcut.id)];
  const labels = members.map((s) => acceleratorLabel(s, platform)).filter(Boolean);
  const isRun = members.every((m) => m.keys[column] === SHORTCUTS.find((s) => s.id === m.id)?.keys[column]);
  return labels.length > 3 && isRun ? `${labels[0]}…${labels[labels.length - 1]}` : labels.join(", ");
}
