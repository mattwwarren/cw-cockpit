// The one shortcut registry. The Electron menu, the main-process key handler, the in-page
// dispatcher, the terminal key pass-through and the Help text are all generated from SHORTCUTS, so
// they cannot drift. Pure data and helpers: no DOM, imports nothing (the Electron main process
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
 *   keys: Keys,
 *   scope: "app" | "main",        // "main" = handled in the Electron main process (works even if the page is wedged)
 *   repeat?: boolean,             // key auto-repeat re-runs it (tab cycling, zoom)
 *   alias?: string,               // id of the shortcut whose Help line this one joins
 *   separatorBefore?: boolean,    // menu separator above this item
 * }} Shortcut
 * @typedef {{key: string, code?: string, ctrlKey: boolean, shiftKey: boolean, altKey: boolean, metaKey: boolean}} KeyInput
 * @typedef {"linux" | "mac"} Platform
 */

/** @type {(linux: string, mac?: string) => Keys} */
const keys = (linux, mac = linux.replace("Control", "Command")) => ({ linux, mac });
/** @type {Keys} */
const unbound = { linux: "", mac: "" };

/** @type {Shortcut[]} */
export const SHORTCUTS = [
  { id: "new-tab", label: "New &Tab…", menu: "File", keys: keys("Control+Shift+T"), scope: "app" },
  { id: "close-tab", label: "&Close Tab (Detach)", menu: "File", keys: keys("Control+Shift+W"), scope: "app" },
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
  { id: "zoom-in", label: "Zoom &In", menu: "View", keys: keys("Control+="), scope: "main", repeat: true },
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
 * Maps a platform name from either side (process.platform, navigator.platform) to a registry column.
 * @param {string} platform
 * @returns {Platform}
 */
export function platformKeys(platform) {
  return /mac|darwin/i.test(platform) ? "mac" : "linux";
}

/**
 * @typedef {{ctrl: boolean, shift: boolean, alt: boolean, meta: boolean, key: string}} Parsed
 * @param {string} accelerator
 * @returns {Parsed | null}  null for an unbound ("") accelerator
 */
export function parseAccelerator(accelerator) {
  if (!accelerator) return null;
  const parts = accelerator.split("+");
  const raw = /** @type {string} */ (parts.pop());
  /** @type {Parsed} */
  const parsed = { ctrl: false, shift: false, alt: false, meta: false, key: normalizeKey(raw) };
  for (const part of parts) {
    const mod = part.toLowerCase();
    if (mod === "control" || mod === "ctrl") parsed.ctrl = true;
    else if (mod === "shift") parsed.shift = true;
    else if (mod === "alt" || mod === "option") parsed.alt = true;
    else if (mod === "command" || mod === "cmd" || mod === "meta" || mod === "super") parsed.meta = true;
    else throw new Error(`unknown modifier ${JSON.stringify(part)} in ${accelerator}`);
  }
  return parsed;
}

/** @type {Record<string, string>} */
const KEY_ALIASES = { esc: "escape", pgup: "pageup", pgdn: "pagedown", return: "enter", left: "arrowleft" };
for (const dir of ["up", "down", "right"]) KEY_ALIASES[dir] = `arrow${dir}`;

/** @param {string} key */
function normalizeKey(key) {
  const lower = key.toLowerCase();
  return KEY_ALIASES[lower] ?? lower;
}

// Shifted punctuation reports a different `key` ("<" for Shift+,), so read the physical key.
/** @type {Record<string, string>} */
const SHIFTED_PUNCTUATION = { Comma: ",", Period: ".", Equal: "=", Minus: "-", Slash: "/", Semicolon: ";" };

/**
 * The accelerator-style key name of a keyboard event.
 * @param {KeyInput} event
 */
function eventKey(event) {
  const { key, code = "" } = event;
  if (Array.from(key).length !== 1) return normalizeKey(key);
  if (/^[a-z0-9]$/i.test(key)) return key.toLowerCase();
  // A non-Latin layout (Ctrl+Q reports "й"): the physical letter key still names the shortcut.
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter && key.charCodeAt(0) > 126) return /** @type {string} */ (letter[1]).toLowerCase();
  if (event.shiftKey && SHIFTED_PUNCTUATION[code]) return SHIFTED_PUNCTUATION[code];
  return key;
}

/** @type {Map<Shortcut, Record<Platform, Parsed | null>>} */
const PARSED = new Map(
  SHORTCUTS.map((s) => [s, { linux: parseAccelerator(s.keys.linux), mac: parseAccelerator(s.keys.mac) }]),
);

/**
 * The registered shortcut a keyboard event triggers, or null (the key belongs to the terminal).
 * @param {KeyInput} event
 * @param {string} platform  "linux" | "mac" | process.platform | navigator.platform
 * @returns {Shortcut | null}
 */
export function matchShortcut(event, platform) {
  const column = platformKeys(platform);
  const key = eventKey(event);
  for (const [shortcut, byPlatform] of PARSED) {
    const p = byPlatform[column];
    if (
      p &&
      p.key === key &&
      p.ctrl === event.ctrlKey &&
      p.shift === event.shiftKey &&
      p.alt === event.altKey &&
      p.meta === event.metaKey
    )
      return shortcut;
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
 * Keys that terminals and readline use, so the app never binds them. Each rule describes one
 * protected family and tests a parsed accelerator.
 * @type {{rule: string, matches: (p: Parsed) => boolean}[]}
 */
export const PROTECTED_TERMINAL_KEYS = [
  {
    rule: "Ctrl+letter without Shift/Alt/Meta (Ctrl+Q is the one exception)",
    matches: (p) => p.ctrl && !p.shift && !p.alt && !p.meta && /^[a-z]$/.test(p.key) && p.key !== "q",
  },
  {
    rule: "Ctrl+[ Ctrl+] Ctrl+\\",
    matches: (p) => p.ctrl && !p.shift && !p.alt && !p.meta && "[]\\".includes(p.key),
  },
  { rule: "Alt+key without Ctrl/Meta (readline Meta bindings)", matches: (p) => p.alt && !p.ctrl && !p.meta },
  {
    rule: "bare Esc, Tab, arrows, Home, End, PgUp, PgDn",
    matches: (p) =>
      !p.ctrl &&
      !p.alt &&
      !p.meta &&
      [
        "escape",
        "tab",
        "arrowup",
        "arrowdown",
        "arrowleft",
        "arrowright",
        "home",
        "end",
        "pageup",
        "pagedown",
      ].includes(p.key),
  },
  { rule: "F-keys except F11", matches: (p) => /^f([1-9]|1\d|2[0-4])$/.test(p.key) && p.key !== "f11" },
];

/**
 * True when any of the shortcut's bindings shadows a protected terminal key.
 * @param {Pick<Shortcut, "keys">} shortcut
 */
export function violatesProtectedKeys(shortcut) {
  return [shortcut.keys.linux, shortcut.keys.mac].some((accelerator) => {
    const parsed = parseAccelerator(accelerator);
    return parsed !== null && PROTECTED_TERMINAL_KEYS.some((protectedKey) => protectedKey.matches(parsed));
  });
}

/** Help line text: "Label\tKeys". Aliases join their base shortcut's keys; long runs abbreviate. */
/** @param {string} platform */
export function shortcutHelpText(platform) {
  /** @type {string[]} */
  const sections = [];
  /** @type {MenuName[]} */
  const menus = ["File", "Edit", "View", "Terminal", "Window"];
  for (const menu of menus) {
    const lines = SHORTCUTS.filter((s) => s.menu === menu && acceleratorLabel(s, platform)).map(
      (s) => `${plainLabel(s.label)} — ${helpKeys(s, platform)}`,
    );
    const hidden = SHORTCUTS.filter((s) => s.menu === null && !s.alias && acceleratorLabel(s, platform)).map(
      (s) => `${plainLabel(s.label)} — ${helpKeys(s, platform)}`,
    );
    sections.push([menu, ...lines, ...(menu === "Window" ? hidden : [])].join("\n"));
  }
  sections.push(
    "Other terminal keys (Ctrl+C interrupt, Ctrl+Z suspend, Ctrl+R history search, Esc, Tab, arrows) always go to the terminal. Closing views or quitting does not stop tmux sessions.",
  );
  return sections.join("\n\n");
}

/** @param {string} label */
const plainLabel = (label) => label.replaceAll("&", "");

/**
 * @param {Shortcut} shortcut
 * @param {string} platform
 */
function helpKeys(shortcut, platform) {
  const labels = [shortcut, ...SHORTCUTS.filter((s) => s.alias === shortcut.id)]
    .map((s) => acceleratorLabel(s, platform))
    .filter(Boolean);
  return labels.length > 3 ? `${labels[0]}…${labels[labels.length - 1]}` : labels.join(", ");
}
