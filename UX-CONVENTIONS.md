# UX conventions

Acceptance criteria for every interface change. They sit on top of
[DESIGN.md](DESIGN.md) (principles and review checklist) and are enforced by
`test/e2e/` flows where they are implemented. Check this list before building
anything; if your change implies a convention that is not here, add it (see
"Extending this list").

Keyboard (desktop app; Linux/Windows shown, macOS uses Cmd where noted):
- Ctrl+Tab / Ctrl+Shift+Tab — next/previous tab, positional, wraps, includes
  tabs inside folded groups.
- Ctrl+PageDown / Ctrl+PageUp — same as above (existing).
- Ctrl+1…8 — jump to tab N; Ctrl+9 — last tab.
- Ctrl+Shift+T — new tab (existing). Ctrl+Shift+W — close (detach) tab
  (existing).
- Ctrl+Q — quit, **always**, including while a terminal is focused.
- Ctrl+Alt+R — restart the cockpit (relaunch the app; tmux sessions survive).
- Ctrl+= / Ctrl+- / Ctrl+0 — zoom in / out / reset.
- Ctrl+, — edit launchers (existing).
- Protected terminal keys — never bound by the app: Ctrl+A…Z without Shift
  or Alt (except Ctrl+Q), Ctrl+`[`, Ctrl+`]`, Ctrl+`\`, Alt+key **without Ctrl/Meta** (readline
  Meta bindings), Esc, Tab, arrows, Home/End, PgUp/PgDn without Ctrl, F-keys
  except F11. Ctrl+Alt+key chords are allowed for app commands; Alt+F4 is owned
  by the OS/window manager and is not an app binding.
- Rule: a registered app shortcut always wins over the terminal; anything not
  registered always reaches the terminal.

Tabs:
- Overflow: no visible scrollbar; left/right arrow buttons appear only when
  tabs overflow and disable at the ends; mouse wheel scrolls the strip; the
  active tab is always scrolled into view.
- Middle-click on a tab closes (detaches) it.
- Focus mode: when the active tab _settles_ in a different workspace than the
  previous settled one, that workspace's group unfolds and all others fold.
  Settling = Ctrl released after a Ctrl+Tab/Ctrl+PageUp/Down cycle, or 400 ms
  with no further switch for any other kind of switch. During a cycle the target
  tab's group unfolds temporarily so the selection is visible, but nothing
  folds and nothing reorders. Manual fold/unfold via the group button still
  works and is respected until the next settle into another workspace.
  A group that focus mode unfolded only on the way (it was folded before the
  switch) folds back when you settle, even if you end where you started: cycling
  A to B and back to A, or clicking B then A within 400 ms, leaves B folded as
  it was. A group you opened by hand is never folded back this way. A click
  settle pending when Ctrl+Tab starts is cancelled; only Ctrl's release settles
  the cycle. The window losing focus while Ctrl is held also ends a cycle. The Window
  menu's Next/Previous Tab are ordinary switches (no Ctrl release follows a
  menu click), so they settle after 400 ms. The restored active tab's workspace
  counts as already settled at startup: the saved fold state stands.

Window chrome:
- One app-drawn top row: menu buttons, drag region, and app-drawn minimize /
  maximize-restore / close buttons using the app's tokens and focus styles
  (Linux/Windows). macOS keeps native traffic lights.
- Double-click on the empty drag region maximizes/restores (native; tested with
  real X11 input, `test/e2e/x-input.mjs`). The window buttons' names follow the
  window state ("Maximize" / "Restore").

Panes:
- Focus indicator never overlaps terminal content: the terminal's rows are
  fully visible in both focused and unfocused panes. The focused pane shows
  focus with its header (accent underline) and its outer border colour only;
  no outline, border or shadow paints inside the terminal, and the last row
  (where Claude Code's status line sits) stays fully inside the pane at any
  window size (`test/e2e/chrome.e2e.mjs`).

Config editor (launchers and server commands; `test/e2e/config-editor.e2e.mjs`):
- A list on the left and the selected item's form on the right; below 720 px they stack
  (list first, then the form with a Back button). A General item at the top of the list holds
  the workspace root and the default launcher.
- The list is a listbox with a roving tabindex: Up/Down/Home/End move the selection, Alt+Up/Down
  (and the Move up / Move down buttons) reorder, Enter moves into the form. Each entry shows
  its name and program; the default launcher shows "★ default"; an entry with a problem shows
  "Problem".
- Only the selected item's fields are on screen: Name, Command (a program with argument rows, or
  "Open a login shell" for launchers) and, for servers, Project directory. The ID and
  environment variables live under Advanced. The live "Will run:" line is pinned under the form.
- Add (blank or a preset), Duplicate and Remove are in the list header. Remove asks inline
  with the safe answer focused; the last launcher cannot be removed; removing the default says
  which launcher is now the default. An ID derived from the name stays unique (`-2`, `-3`...) and,
  for items created in the editor, follows renames until it is edited by hand.
- Validation is the server's: problems show under the field they belong to and the footer counts
  them ("N problems" jumps to the first). Save is disabled while the file is unchanged or invalid.
- Save keeps the editor open (focus moves to Close) and the rest of the app reloads its config.
  Esc or Close with unsaved changes asks "Discard changes?" (Keep editing has focus; Esc keeps
  editing). Focus returns to whatever opened the editor.

General: visible focus on every control, 24×24 px minimum targets, WCAG 2.2 AA
contrast, focus returns to the invoking control when a dialog/menu closes.

## Extending this list

A new convention is added here **and** gets an e2e test in the same change, or it
is not a convention yet. If the operator's request implies a rule that is not
listed (a new shortcut family, a new kind of control, a new status), write it as a
convention in this file, flag it in your report so the operator can object, and
test it. Conventions are testable statements ("Esc closes and focus returns to the
invoking control"), not tastes. Shortcut conventions also go into
`public/lib/shortcuts.js` (never only here).

## Known gaps

Conventions above that the app does not yet implement. Each is tagged with the
task that delivers it; that task deletes its own line when it lands. A behaviour
not listed here is expected to hold today.
- macOS: the Command-key shortcuts and the native application menu are generated
  from the registry but unverified (no Mac in the loop). The Linux/Windows keys
  are covered by `test/e2e/keyboard.e2e.mjs`.
- Tab strip accessibility: with tabs open, axe reports `aria-required-children` (each
  tab's close button sits inside the `role=tablist`) and `label-content-name-mismatch`
  (a group button's accessible name is the full path, its visible text the short label).
  `test/e2e/tabs.e2e.mjs` therefore scans only the new scroll arrows. Not scheduled;
  flagged by Task 7.
- Window chrome: drag-resizing a frameless window from its edges is unverified on GNOME/KDE
  (the e2e window manager, icewm, cannot judge it), and the macOS traffic-light inset
  (`--traffic-lights-width`) is a guess (no Mac in the loop).
- General: visible focus, 24×24 targets, AA contrast and focus return hold
  everywhere except the two violations recorded in
  `test/e2e/axe-allowlist.json` (tree `aria-required-children`, the root row's
  `label-content-name-mismatch`). That file is
  the exact list of known failures and may only shrink. Delivered by Task 10.
