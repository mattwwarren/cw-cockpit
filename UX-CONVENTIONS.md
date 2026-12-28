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
- Ctrl+Shift+T — new tab (existing). Ctrl+Shift+W — close tab (see Tabs). Ctrl+Shift+N — new
  scratch note.
- Shift+Enter in a terminal sends ESC CR, the same bytes as Alt+Enter, so a program that takes Alt+Enter
  as "new line" (Claude Code) takes both. It is a translation in the pane, not an app shortcut; Alt+Enter
  still reaches the terminal unchanged (`test/e2e/tab-session.e2e.mjs`).
- Ctrl+Alt+O (Cmd+O on macOS), File > Open File… or + > Open file… focuses a path field.
  Enter opens an absolute or workspace-relative path in a new preview tab or focuses an
  existing preview. A failed open keeps the field editable. Esc returns to the opener
  (`test/e2e/open-file.e2e.mjs`). Ctrl+O stays with the terminal.
- Ctrl+Q — quit, including while a terminal is focused. With unsaved config-editor changes it asks
  first and waits for the answer (see Config editor below).
- Ctrl+Alt+R — restart the cockpit (relaunch the app; tmux sessions survive).
- Ctrl+= / Ctrl+- / Ctrl+0 — zoom in / out / reset.
- Ctrl+, — edit launchers (existing).
- Protected terminal keys — never bound by the app: Ctrl+A…Z without Shift
  or Alt (except Ctrl+Q), Ctrl+`[`, Ctrl+`]`, Ctrl+`\`, Alt+key **without Ctrl/Meta** (readline
  Meta bindings), Esc, Tab, arrows, Home/End, PgUp/PgDn without Ctrl, F-keys
  except F11. Ctrl+Alt+key chords are allowed for app commands; Alt+F4 is owned
  by the OS/window manager and is not an app binding.
- Rule: a registered app shortcut always wins over the terminal; anything not
  registered always reaches the terminal, except the drag-cancel Esc below.
- The keys listed here are the defaults; config.json `keybindings` can change them. Whatever matches or shows
  a shortcut in the page or in the Help dialog uses the keys in effect, never the defaults: a replaced key
  goes back to the terminal, and Help has no line for a shortcut without a key
  (`test/e2e/rebind.e2e.mjs`, on Linux). The exception is the config editor's Keyboard shortcuts section, which
  shows the keys being edited and marks the rows that wait for a restart (see Config editor).
- The shortcuts the main process runs (quit, restart, zoom...) and the native menus keep the keys the app
  started with; a change to them applies after a restart (`test/e2e/rebind-main.e2e.mjs`). Until then the old
  key still acts, the new one reaches the terminal, and Help shows the old one. An app shortcut that was given
  a key the main process still holds has no key until the restart (`test/shortcuts-main.test.mjs`).
- A menu shows a key only where that is safe. macOS makes every key shown in a menu active, so there the menu
  items of app shortcuts, which can be rebound without a restart, show none; Help lists them
  (`test/desktop-menu.test.mjs`; unverified on a Mac).
- Drag-cancel Esc, an explicit and bounded exception to the protected-keys rule: Esc cancels a pane or
  tab drag, and only while a pointer drag is active (button held, past the 6 px threshold, until
  release). It is the keyboard half of that one pointer gesture, not an app shortcut (no `SHORTCUTS`
  entry, no registry change), and the terminal does not receive that Esc, because in a Claude Code pane
  a stray Esc interrupts the agent. Outside an active drag Esc is never touched and always reaches the
  terminal. A pointer that reports no button held ends the gesture, so a lost release cannot leave Esc
  swallowed (`test/e2e/pane-drag.e2e.mjs`).

Mouse in a terminal (`test/e2e/terminal-mouse.e2e.mjs`):
- Drag across text in a shell selects it and copies it to the system clipboard on release, as
  tmux and X terminals do; the highlight clears on release. Double-click copies a word,
  triple-click a line.
- Shift-drag (Option-drag on macOS) makes a selection that stays highlighted until the next click;
  Ctrl+Shift+C (Cmd+C) copies it.
- A program that asked for the mouse (claude, vim, less) gets clicks and drags instead and does its
  own selection and copy.
- Typing (a printable key, Ctrl+C, Enter, Backspace or an arrow) while a shell is scrolled up
  returns it to the live bottom and the key reaches the shell (`test/e2e/terminal-scroll-typing.e2e.mjs`);
  the wheel, a click and focus do not leave scroll mode. A key typed inside an inertial-scroll burst
  may need one extra keystroke.
- Ctrl-click (Cmd-click on macOS) on a URL opens it in the system browser; a plain click does not.
- The mouse never manages the hidden tmux: no right-click menu, and no Ctrl- or Alt-drag that
  splits, moves or kills panes.

Tabs:
- Overflow: no visible scrollbar; left/right arrow buttons appear only when
  tabs overflow and disable at the ends; mouse wheel scrolls the strip; the
  active tab is always scrolled into view.
- Closing a tab (its × button, middle-click, Ctrl+Shift+W) ends the terminals in it. With nothing running
  it closes at once. With a process running (a program under the shell, a script or subshell a shell runs,
  or a program the shell replaced itself with; what a login shell's startup files run counts too,
  `test/e2e/terminal-exit.e2e.mjs`), a dialog names it: Keep tab has focus and Esc is the same
  answer (focus goes back where it was), Close tab ends the session. After Close tab it checks again, and a
  terminal busy since the question is asked about. If the check fails the dialog still asks. A terminal
  that cannot be ended keeps the tab open with the reason. Claude background sessions are detached, never ended; closing a pane, moving the
  last pane out and quitting leave sessions running (`test/e2e/tab-close.e2e.mjs`,
  `test/terminal-activity.test.mjs`).
- Rename: the tab's context menu (Rename…), a double-click on the tab, or F2 on the focused tab opens a name
  field. Enter or leaving the field keeps the text, Esc keeps the old name, and an empty name returns to the
  automatic one. The name survives a restart and a split (`test/e2e/tab-session.e2e.mjs`).
- Reorder: a tab moves inside its own workspace group only, never into another group. The tab's context
  menu (right-click, or the Menu key or Shift+F10 on the focused tab button, which the browser raises as
  the same event) offers Move left, Move right and Rename…; the first tab cannot move left, the last cannot move
  right, and focus returns to the tab. A mouse or pen drag on the tab button does the same, by the
  pointer's x position only; no click follows a drag. The order is saved and group order does not change
  across a reload (`test/e2e/pane-menu.e2e.mjs`, `test/e2e/pane-drag.e2e.mjs`, `test/e2e/pane-move.e2e.mjs`).
- Semantics: the tab buttons are the tabs of a tablist (one per workspace group, one for the Servers
  drawer); the close buttons are real buttons beside them, outside the tablist. Each group button is
  named by its own visible text (short label, tab count) and describes the full path
  (`test/e2e/a11y-kit.mjs`, read from the browser's accessibility tree).
- A scroll arrow that has keyboard focus when it hides or disables hands focus on (the other arrow, else "+").
- Group folding is manual: a group folds or unfolds only with its button. Opening a tab, Ctrl+Tab,
  Ctrl+PageUp/Down, Ctrl+1..9, the Window menu and clicks never fold any group. A switch to a tab in
  a folded group unfolds that group, so the selection is never hidden. The fold state is saved and
  restored as it was (`test/e2e/tabs.e2e.mjs`).

Servers drawer:
- Ctrl+Tab / Ctrl+Shift+Tab (and Ctrl+PageDown / Ctrl+PageUp) cycle the drawer's server tabs, wrapping,
  while keyboard focus is inside the drawer (a server's terminal or its tabs); the work tabs do not move.
  Anywhere else the same keys cycle the work tabs. The Help text says so
  (`test/e2e/servers-keys.e2e.mjs`).
- Every server still running has a view after the app restarts, saved or not; one that exited comes
  back only if its view was saved. Start server on a running command shows that session and says so
  ("... was already running; showing it."); it never starts a second copy. The picker labels a
  running command "(running: show it)" and keeps it choosable even if the program is no longer on
  PATH (`test/e2e/servers-reattach.e2e.mjs`). Relaunching an exited server while another copy of the
  same command runs is refused, and the banner says to close that view and use the running one.
  Saved views whose sessions are gone stay saved (terminals off on a LAN bind, an empty tmux).
- The LAN server has a line of its own under the server message, not a tab: it is not a configured command
  and has no terminal. The line shows only while LAN access is on ("LAN server: http://... (interface)") or
  stopped for a reason ("LAN access is off: ..."). Copy URL and Turn off are only on the desktop app's own page;
  a LAN page sees the address alone. The token is never on screen, only on the clipboard. When a button that has
  focus goes away, focus moves to Start server, or to Edit server commands when that is disabled
  (`test/e2e/lan.e2e.mjs`).

Window chrome:
- One app-drawn top row: menu buttons, drag region, and app-drawn minimize /
  maximize-restore / close buttons using the app's tokens and focus styles
  (Linux/Windows). macOS keeps native traffic lights and the native menu bar; its top row is an
  empty drag region holding the traffic lights, with the tabs and sidebar below it
  (`test/e2e/mac-titlebar.e2e.mjs`).
- The window never scrolls sideways: tab overflow stays inside the tab strip
  (`test/e2e/tabs.e2e.mjs`).
- Double-click on the empty drag region maximizes/restores (native; tested with
  real X11 input, `test/e2e/x-input.mjs`). The window buttons' names follow the
  window state ("Maximize" / "Restore").
- Ctrl-click (Cmd-click on macOS) on a printed path to a `.md`, `.markdown`, `.html` or `.htm` file
  opens it in a preview pane beside the terminal; a plain click does not; the same path again focuses
  the existing preview; the terminal keeps focus (`test/e2e/preview-links.e2e.mjs`). Known gaps:
  paths split by a wrapped line or printed after wide characters are not linked; `~/` paths are not
  linked; a relative path resolves against the pane's launch directory, not its live cwd; there is no
  hover underline on a path (the click is mapped to its cell, so nothing is armed on hover).

Panes:
- A split divider is a focusable `separator` named “resize panes” with a fixed 0–100 percentage
  scale for the first pane's share. Its value follows creation, restoration, pointer resizing and
  keyboard resizing. Left/Right resize side-by-side panes; Up/Down resize stacked panes in 3-point
  steps, retain focus and clamp each pane to 120px when the available span permits. Pointer dragging
  uses the same limits. The divider has a visible focus indicator and a 24px hit target
  (`test/e2e/split-divider.e2e.mjs`, `test/layout.test.mjs`).
- Terminals draw in the configured font and text size (config.json `appearance`); a saved change
  reaches every open terminal at once, background tabs included, and refits it, with no reload
  (`test/e2e/appearance.e2e.mjs`).
- The colour theme is config.json `appearance.theme`: "system" (default, follows the operating system),
  "light" or "dark". An explicit theme wins over the system's preference everywhere at once: the interface,
  terminals, the Squad board and file previews, and in the desktop app the window itself
  (`nativeTheme`); saving it from the editor's General item (Theme) re-themes all of them with no reload
  (`test/e2e/theme.e2e.mjs`). In both light and dark, the terminal, the Squad board and the pane header
  edges show their own token colours, never an off-token frame (`test/e2e/theme-surfaces.e2e.mjs`).
  On Linux, "system" also asks the desktop settings (`gsettings`) when Electron reports light, because
  Electron sees no dark preference on a desktop without xdg-desktop-portal.
- A work terminal whose session ended with its tmux server (a reboot, or a shutdown that stopped
  tmux first) is never closed for it. Its pane stays, and after a restart the saved layout brings it
  back, with a banner: "This Claude session ended with its terminal (a restart?). Resume the
  conversation." or "This terminal ended with its tmux server (a restart?). Start it again here."
  Pressing the banner starts it again under the same session name and attaches
  (`test/e2e/resume.e2e.mjs`).
- A saved pane whose source (the Claude session list, the terminal list) stays unavailable for 15 s after a
  start is skipped, and the stored layout is left untouched. A message at the top of the sidebar names the
  source and gives the next step: the skipped panes are still saved, and restarting the cockpit once
  the source is available brings them back. It shows with the workspace tree open or collapsed, is
  announced once, and stays until its "Dismiss restore message" button is used; focus then moves to the
  next sidebar control (`test/e2e/missing-tools.e2e.mjs`).
- Without WebGL, terminals draw with the DOM renderer (`test/e2e/terminal-renderer.e2e.mjs`).
- Focus indicator never overlaps terminal content: the terminal's rows are
  fully visible in both focused and unfocused panes. The focused pane shows
  focus with its header (accent underline) and its outer border colour only;
  no outline, border or shadow paints inside the terminal, and the last row
  (where Claude Code's status line sits) stays fully inside the pane at any
  window size (`test/e2e/chrome.e2e.mjs`).
- A preview pane is read-only and inert: the server renders the file to sanitised HTML and the
  page shows it in a script-free, sandboxed frame (`test/e2e/preview.e2e.mjs`). It re-reads the
  file while its tab is visible and keeps the scroll position; a change or a deletion keeps the last
  good text and shows a note; a file outside the workspace root shows the rule and none of its
  content. It moves like any pane and never decides a tab's group unless it is alone in the tab
  (`test/e2e/preview-links.e2e.mjs`). Registered shortcuts still work with it focused. Known gaps:
  no relative images or stylesheets in a preview; files outside the root cannot be previewed.
- Source in a preview header shows the original markup as plain text. Rendered switches back
  in the same pane. Both views follow file updates (`test/e2e/open-file.e2e.mjs`).
- Input typed while a terminal is still connecting is kept (up to 64 KB) and sent in order when it
  opens. If the connection closes before it opened, the pane shows "connection closed" and the typed
  text is dropped, not replayed on reattach; input past the limit shows a banner instead of vanishing
  (`test/e2e/terminal-input.e2e.mjs`, `test/input-buffer.test.mjs`).
- A Claude pane the server refuses to attach (a LAN server without `COCKPIT_ALLOW_LAN_LAUNCH=1`) says so in its
  banner and names the variable. The banner is disabled, because trying again cannot help, and no connection is
  opened (`test/e2e/lan-claude-off.e2e.mjs`).
- When a configured non-server terminal command exits, the same pane prints its exit status and
  starts a login shell. The terminal stays usable until that shell exits (for example, with Ctrl+D);
  if it was the tab's last pane, the tab closes. An exited
  configured server keeps its pane and offers a "Relaunch server" button. The button restarts the
  configured command in the same tmux session and is available only while the process is exited. If
  that server pane had focus at exit, focus moves to the button so Enter relaunches it
  (`test/e2e/terminal-exit.e2e.mjs`).
- Moving a pane never restarts its session: the terminal and its socket are re-parented, not rebuilt
  (`test/e2e/pane-move.e2e.mjs`). Every pane header (not a Servers-drawer pane) has a "pane actions" `⋯`
  button; Enter opens its menu (Move to new tab, Move to tab, Swap with), Esc closes it and focus returns
  to the button (`test/e2e/pane-menu.e2e.mjs`). Drag is never the only route: the menu reaches every move.
- A moved pane keeps focus, with the keyboard in its terminal. Move to tab (and a drop on a tab button)
  puts the pane right of that tab's focused pane in a 50/50 row split and makes that tab active; a source
  tab left empty closes without ending its session. A move that changes a tab's first pane regroups the
  tab; a swap keeps focus on the pane that was acted on (`test/e2e/pane-move.e2e.mjs`,
  `test/e2e/pane-scenario.e2e.mjs`).
- Pane drag (mouse or pen, by the header only; never the terminal body, a header button or touch): a mark
  shows the drop. An edge of another pane in the same tab splits that side (50/50), its middle swaps, another
  tab's button moves the pane into that tab, and empty tab strip makes a new tab (not offered for a pane that
  is alone in its tab). A drop on the dragged pane itself or on its own tab's button does nothing. Esc cancels
  (see the Keyboard section) (`test/e2e/pane-drag.e2e.mjs`).

Scratch notes (`test/e2e/notes.e2e.mjs`):
- "New scratch note" in the `+` menu, File > New Scratch Note or Ctrl+Shift+N opens a tab with a
  focused plain-markdown editor. The note is one `.md` file in the configured folder
  (`notesDir`, default `notes/scratch` under the workspace root); no file exists until there is text.
- It saves as you type and the pane says where. "Copy all" copies the whole note.
- Closing a note keeps its file. A file changed elsewhere is never overwritten without asking
  ("Keep mine" / "Load file"). When text cannot be saved, closing or quitting asks once, with
  "Keep note" focused, even if the save never answers. In a browser, reload and tab close are held
  back by the browser's own question.
- A deleted or moved file never empties the editor: the pane says so and offers "Save it again".
- A terminal opened from a note starts in the workspace root.
- A note pane moves and splits like any pane and, like a preview, decides a tab's group only when
  alone in it.

Launchers:
- An argument containing `{{name}}` asks for that value before launch. Each distinct name appears
  once, in first-use order, as a labelled text field. Submitted values stay inside the argv element
  that contained the placeholder; no shell expansion or command substitution occurs. Cancel or Esc
  launches nothing and returns focus to the control that opened the launcher menu
  (`test/e2e/template-arguments.e2e.mjs`). Server commands cannot use templates because they start
  without an operator prompt. A `{{client}}` field suggests names from the cw status feed; stale,
  empty or unavailable suggestions are described in the form, and the value remains editable. This
  list includes fine and idle clients that the status rail filters out.

Workspace tree: a list of rows, each a button with its nesting level (`aria-level`), `aria-expanded`
and a name that includes its terminal count; the "more" button of a row sits beside it. It is not an
ARIA tree (no arrow-key navigation), so it is not marked up as one.

Config editor (launchers and server commands; `test/e2e/config-editor.e2e.mjs`):
- A list on the left and the selected item's form on the right; below 720 px they stack
  (list first, then the form with a Back button). A General item at the top of the list holds
  the workspace root, the default launcher, and (launchers only) the Theme, Font and Terminal text size
  (`test/e2e/appearance.e2e.mjs`).
- General is drawn from `config.schema.json` (`public/lib/config-schema.js`, `features/config-editor/general.js`):
  each scalar or choice setting is a labelled field with the schema's description as its hint, a text
  input (placeholder: the default) or a select; blank, or a select left on its default, removes the
  key. Settings the schema marks `x-advanced` are in a collapsed "Advanced" group that opens by itself
  when one of its fields has a problem (`test/e2e/config-schema.e2e.mjs`). Hand-written widgets exist
  only where the schema names one (`x-editor`).
- A setting an environment variable is overriding (the schema's `x-env`; the server tells the editor)
  carries a "$" marker button beside its label, named "Set by the environment variable NAME". Hover or
  keyboard focus shows a tooltip (`role="tooltip"`, the button's description) with the variable, its
  value and that it overrides the saved value; Escape hides it without closing the editor, and the
  collapsed Advanced summary says "N set by the environment". The saved value stays editable.
- General in Launchers has a collapsed "Keyboard shortcuts" section after Keep awake: a row per shortcut under
  its menu, each with a name of its own, its id and its keys in the document being edited ("Not bound" when it
  has none). The section shows the draft, not the keys in effect, so two kinds of row say more. Every shortcut
  the main process runs says "Applies after restart" (in a browser: "Works in the desktop app only."). An app
  shortcut given a key the main process still holds says "No key until restart" and names the holder. Only this
  platform's keys are edited; the other platform's are kept (`test/e2e/keybindings-capture.e2e.mjs`).
- Changing a shortcut: its keys are a button. Enter, Space or a click starts recording ("Press a key…") and the
  next combination is taken, including those the app or the main process would run (Ctrl+Q, Ctrl+S). Bare Esc
  cancels and leaves the editor open; bare Backspace or Delete unbinds; Tab and Shift+Tab cancel and move
  focus; losing focus or a click elsewhere cancels. Modifiers alone and held keys are ignored. Focus stays on
  the row. Reset goes back to the default, Unbind removes the key, and both leave focus on the keys
  (`test/e2e/keybindings-capture.e2e.mjs`, `test/key-capture.test.mjs`). These keys belong to the focused button,
  not to the shortcut registry.
- A shortcut that may not have its key keeps showing it, with the reason on its row; a clash is on both rows,
  each naming the other. The section opens by itself, "N problems" moves focus to the row, and Save waits. A
  problem of the other platform's keys starts with its name ("macOS: …"). An unknown id, or a block that is not
  an object, has a Remove button. Every change, and the start and cancel of a recording, is said in a polite
  live region. Reverting and saving another setting keep the block as it is in the file
  (`test/e2e/config-editor-keybindings.e2e.mjs`). Opening the editor applies the file's app
  shortcuts at once, and so does saving; writing the file alone applies nothing
  (`test/e2e/rebind.e2e.mjs`, on Linux).
- General in Launchers also holds the optional Art server URL. Its hint explains that
  changes apply after a restart and that `COCKPIT_ART_URL` takes precedence. Clearing
  the field removes the saved origin (`test/e2e/art-setting.e2e.mjs`).
- A choice among this computer's live hardware (Network interface) lists what is there now, each entry as
  "name (address)". A saved one that is gone stays listed as "- not present" and is never replaced silently. A page
  that may not choose shows the saved value in a read-only input, with the reason as its hint
  (`test/e2e/lan.e2e.mjs`).
- The list is a listbox with a roving tabindex: Up/Down/Home/End move the selection, Alt+Up/Down
  (and the Move up / Move down buttons) reorder, Enter moves into the form. Each entry shows
  its name and program; the default launcher shows "★ default"; an entry with a problem shows
  "Problem".
- Only the selected item's fields are on screen: Name, Command (a program and one Arguments field,
  or "Open a login shell" for launchers) and, for servers, Project directory. The ID and environment
  variables live under Advanced. The live "Will run:" line is pinned under the form.
- Arguments are space-separated text; single or double quotes keep spaces inside one argument, and
  backslash escapes the next character outside single quotes. This only tokenizes the text: no shell
  expansion or execution occurs. The "Will run:" preview and saved command array use those tokens
  (`test/e2e/config-editor.e2e.mjs`).
- Add (blank or a preset), Duplicate and Remove are in the list header. Remove asks inline
  with the safe answer focused; the last launcher cannot be removed; removing the default says
  which launcher is now the default. An ID derived from the name stays unique (`-2`, `-3`...) and,
  for items created in the editor, follows renames until it is edited by hand.
- Validation is the server's: problems show under the field they belong to and the footer counts
  them ("N problems" jumps to the first). Save is disabled while the file is unchanged or invalid.
- A check or save that fails says why in the footer, keeps the text and never stays on "Saving…"; it can be
  tried again (`test/e2e/config-editor-errors.e2e.mjs`).
- Save keeps the editor open (focus moves to Close) and the rest of the app reloads its config.
  Esc or Close with unsaved changes asks "Discard changes?" (Keep editing has focus; Esc keeps
  editing). Focus returns to whatever opened the editor.
- Ctrl+S (Cmd+S on macOS) saves while the editor is open, exactly like the Save button (nothing happens
  when Save is disabled). It is a key internal to the modal dialog (the ARIA dialog carve-out), not a
  registered app shortcut: no terminal can hold focus behind a modal, and Ctrl+S must keep reaching
  terminals everywhere else (`test/e2e/config-editor-actions.e2e.mjs`).
- Quit (Ctrl+Q), Restart (Ctrl+Alt+R) and closing the window (the Close button, the window manager)
  with unsaved editor changes show the same "Discard changes?" question instead of leaving; Keep editing
  stays (a cancelled restart schedules no relaunch), Discard leaves. A page that does not answer within
  1.5 s (wedged renderer) is left behind, so Ctrl+Q always quits in that case. Once the page has
  shown the question it waits for the answer, with no timeout. Reload (Ctrl+Shift+R, View > Reload)
  asks the same question and stays in the window when kept
  (`exit-guard.mjs`, `test/e2e/config-editor-exit.e2e.mjs`).
- Revert in the stacked (narrow) layout moves focus to the form's heading, because the list is hidden
  there; wide, to the selected list item. The screen-reader status says a result again when it comes
  back after "Checking…" (`test/e2e/config-editor-focus.e2e.mjs`).

General: visible focus on every control, 24×24 px minimum targets, WCAG 2.2 AA
contrast, focus returns to the invoking control when a dialog/menu closes. Holds in both colour
schemes: `test/e2e/a11y.e2e.mjs` (light) and `a11y-dark.e2e.mjs` run a full-page axe scan of the main
window, a nested tree, tabs in several groups, the Servers drawer, a menu and the config editor, walk
every Tab stop for a focus ring and a 24×24 target, and check hover contrast; `test/contrast.test.mjs`
checks every text, rule and status token pair in both themes. `test/e2e/axe-allowlist.json` is empty.

Shared controls: a glyph button that acts on a row, tab or pane has the class `iconbtn` (and
`iconbtn-close` when it closes or detaches, `iconbtn-boxed` when it stands alone on a bar: new tab, scroll
arrows, server settings); a menu is `.menu`; text for assistive technology only is
`.sr-only` (all in `styles/controls.css` and `base.css`). Heights come from `--control-sm/md/lg`.

## Squad board

- “Squad board” in the New Tab menu and “Show squad board” (Ctrl+Shift+O,
  Cmd+Shift+O on Mac) reveal one movable board pane per window. The shortcut
  dismisses the launcher menu without returning focus to its opener. A ticket
  row is a native button; activating it opens one inline disclosure, and
  activating it again closes the disclosure while keeping focus on the row.
  Closing the board detaches only its view. The final board tab returns focus
  to New Tab. (`test/e2e/board-pane.e2e.mjs`)
- The board canvas is the main thing on the board: it fills the pane's content width, is 16:9 in a tall pane
  and the pane's full visible height in a short wide one, with a floor of 12rem in a narrow pane. It never
  exceeds the visible pane height, so the ticket list and legends sit below it and are reached by scrolling.
  It repaints when the pane or window resizes and picks map through the resized canvas
  (`test/e2e/board-size.e2e.mjs`).
- Focus rings on the board follow the last real input (`data-input` on `<html>`, set by
  `public/core/input-modality.js`): a key press shows the ring on the pane title and on rows, a mouse or
  touch gesture never does, even when a script moves focus (tab activation, a row that goes away)
  (`test/e2e/board-focus.e2e.mjs`).
- The board retains its place during shared cw updates. Loading, partial,
  stale, disconnected, and empty states use text labels; unavailable facts are
  written as “Unavailable”. The feed status stays visible while scrolling.
  When rows change above a scrolled reader, the first surviving visible row
  keeps its position. The board scrolls only as far as needed to keep a
  visible focused row or its successor in view. Shared polls preserve text
  selected in an unchanged disclosure. Client status changes leave ticket order
  and focus in place
  (`test/e2e/board-pane.e2e.mjs`, `test/e2e/board-list.e2e.mjs`).
  A gate-only row clears its selection when it disappears during a partial
  poll and returns collapsed (`test/e2e/board-render-lifecycle.e2e.mjs`).
- Picking a creature on the board focuses and scrolls to its ticket button,
  then opens its details. A repeat pick keeps those details open. Roster and
  waiting groups use native disclosures with exact counts and ticket buttons.
  Those buttons reach the same ticket details and keep session attachment on
  the explicit Open controls (`test/e2e/board-render.e2e.mjs`).
- A background, minimized or closed board stops drawing and resumes from the
  latest accepted poll (`test/e2e/board-render-lifecycle.e2e.mjs`).
  If no board pane exists, the shared poll requests just the rail envelope.
  A background tab still requests the complete board. Reopening after a
  rail-only interval shows Loading with the retained last-known tickets and
  unavailable verified Open controls until the next full observation.
  The field starts a new baseline and uses authoritative departures only
  (`test/e2e/board-poll.e2e.mjs`).
- Cosmetic live art takes effect at an actual evolution, with immediate
  selection at the event for reduced motion. Hidden views release live art
  demand. Art delivery and failure preserve native ticket controls, focus
  and access to existing sessions (`test/e2e/board-live-art.e2e.mjs`).
- Ticket selection shows session actions without attaching. Verified Open requires its own refresh results
  and the latest board and Claude observations to confirm the same full session identity. It waits for
  overlapping refreshes before focusing or placing a pane. The previous roster remains visible
  while a new pair is pending. Open can wait for that pair and proceeds only if both sources settle
  successfully and the same cw session, short reference and full identity are still verified.
  An accepted failure or contradictory observation blocks that Open even if a later refresh recovers.
  Switching tabs cancels a pending Open.
  A split is offered only when both sides retain
  at least 360 CSS px (`test/e2e/board-navigation.e2e.mjs`).
- Open focuses an existing matching pane across tabs, including a saved background pane whose first attach
  still needs an identity check. Unknown or changed identity under a reused short reference blocks navigation.
  Link orchestrator is available when the verified target cannot be opened. Manual orchestrator links are
  window-local focus shortcuts per client. They survive ticket changes and
  target the same mounted, connected pane, including beside the board. A temporary socket drop keeps the
  shortcut. Closing or replacing the pane or reloading the window clears it. An ended terminal clears its shortcut
  even when the pane stays open and can be resumed
  (`test/e2e/board-manual-link.e2e.mjs`).
- An identity-bound pre-open rejection keeps the pane and offers reattach to the original full
  identity. A reported child exit removes the pane and clears its manual shortcut. The reattach
  control receives focus when the failed pane owned terminal focus (`test/e2e/board-connection.e2e.mjs`).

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
- Touch cannot drag panes or tabs, and tab reorder has no touch route yet: pane moves have the `⋯` menu,
  but reordering a tab by touch has nothing (the tab context menu needs a right-click, Menu key or Shift+F10). Not scheduled.
- macOS: the Command-key shortcuts and the native application menu are generated
  from the registry but unverified (no Mac in the loop). The Linux/Windows keys
  are covered by `test/e2e/keyboard.e2e.mjs`. For a Mac, rebound shortcuts are
  checked only as a menu template:
  not that an app shortcut's old key is dead, nor that a rebound Quit frees Cmd+Q.
  Recording a key on a Mac (Cmd combinations, and the menu's accelerators being ignored meanwhile) is unverified.
- Recording a key in a browser: a combination the browser or the system keeps for itself (Ctrl+T, Ctrl+W) never
  reaches the page, so it cannot be recorded there.
- Keyboard route out of a terminal: Tab is typed into the shell, and no registered shortcut moves focus
  from a terminal to the sidebar, the title-row menu or the Servers drawer (only tab switching, Ctrl+Shift+T,
  Ctrl+Shift+B/J toggles). A keyboard-only user cannot reach those controls from a terminal
  (WCAG 2.1.2 asks for a documented way out). Needs a product decision on the key; not scheduled.
- Input lost after Ctrl+Tab (cause unknown): once in about eight full e2e runs, text typed into the second
  terminal right after a Ctrl+Tab never arrived (`keyboard.e2e.mjs`). Not reproducible in 24 isolated and
  CPU-loaded runs, so not fixed; the test resends and prints `E2E-INPUT-RESEND test=... count=N` on stderr
  each time it does. Input typed while a socket was still connecting is a different, fixed cause.
- macOS mouse: Option-drag selection and Cmd-click on links are unverified (no Mac in the loop);
  `test/e2e/terminal-mouse.e2e.mjs` covers the Shift-drag and Ctrl-click equivalents.
- Work tabs are marked up as a tablist but do not yet have arrow-key navigation (the Servers drawer does);
  each tab is a normal Tab stop.
- Window chrome: drag-resizing a frameless window from its edges is unverified on GNOME/KDE
  (the e2e window manager, icewm, cannot judge it), and on macOS the traffic-light position and the
  double-click on the title row are unverified (no Mac in the loop).
- Not covered by any scan: hover and focus states of controls not listed in `test/e2e/a11y-kit.mjs`,
  and screen-reader output beyond what axe and the accessibility tree show (whether a name is meaningful).
