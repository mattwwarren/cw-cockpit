# Architecture

How cw-cockpit is laid out, where new code goes, and what each gate protects.
Read this before changing anything under `public/`. Interface rules live in
[DESIGN.md](DESIGN.md) and [UX-CONVENTIONS.md](UX-CONVENTIONS.md); the change
procedure is the [ui-change skill](.claude/skills/ui-change/SKILL.md).

## The shape

- Root `*.mjs` (+ `pty_bridge.py`): the Node server and Electron shell. These are
  `tsc --strict`.
  - `server.mjs` reads the environment and starts the primary listener. `cockpit-app.mjs` builds one instance
    of every API and routes requests to them; `listener.mjs` is one HTTP + WebSocket listener;
    `pty-attach.mjs` joins a WebSocket to a pty. `launcher.mjs` owns tmux and launching; `cw_feed.mjs` reads cw.
  - `http-guards.mjs` holds the request guards and the `ListenerPolicy` (Hosts, Origins, token, shell access,
    Claude attach, LAN management). A listener binds its policy to each request, and **an API asks
    `policyOf(req)`, never a process-wide flag**: two listeners share the same APIs.
  - `lan-server.mjs` runs the second, LAN listener as the `lan` setting says; only `main.mjs` starts it.
    `lan-settings.mjs` checks the live interfaces and who may save a `lan` change, `lan-api.mjs` is `/api/lan*`, and
    `public/lib/lan.js` has the rules both sides share. Lock order: a config save's turn may wait for a LAN
    transition, a LAN transition never waits for a save.
  - `tmux-list.mjs` reads the tmux session list and nudges tmux to reap a dead pane that has no exit status.
  - `pty-input.mjs` is the browser input gate for a tmux pane: it classifies WebSocket input
    (mouse, focus and terminal replies are not keys) and leaves tmux copy-mode before a typed key.
  - `servers-api.mjs` is the Servers drawer's API (`/api/servers`, `/api/servers/launch`,
    `/api/servers/relaunch`): a server command already running is answered with its session, never
    started twice, and two concurrent starts of one command share one launch.
  - `terminals-api.mjs` is the launch-and-terminals API (`/api/launchers`, `/api/launch`, `/api/terminals`
    with its `ended` list, `/kill`, `/resume`, `/activity`: what still runs in a terminal, read by
    `terminal-activity.mjs` from the pane's own process and what runs under it, via `ps` and the tmux
    client's narrow `listPanes`). Its POST routes are dispatched by path through `action(path)`. It records the terminals on the server's own clock
    and tells whether an attach ended because the tmux server went (the pane stays): the tmux client's
    last words end in `[server exited`, the page is still attached, and tmux confirms. Only a kill
    forgets a record: absence never does, since a dead tmux looks the same.
    `session-records.mjs` is the record store (reads never write; read-modify-write under a pid/token
    lock file; corrupt files moved aside under the lock; age counted from the last time a cockpit was
    alive; tombstones for forgets). `records-config.mjs` picks its file: the operator's only on the
    default tmux socket (`DEFAULT_TMUX_SOCKET` in launcher.mjs). `claude-sessions.mjs` reads Claude
    Code's per-process session files (captured fixtures in `test/fixtures/`). `resume-plan.mjs` decides
    a resume's command and directory.
  - `config-editor.mjs` validates and atomically saves the launcher config (the General settings are
    validated from `config.schema.json`; `VALIDATED_ELSEWHERE` lists the few with a validator of their own);
    `env-overrides.mjs` is the one reading of a schema setting's `x-env` variable (precedence: environment,
    saved value, schema default) and `runtime-settings.mjs` resolves the settings the server reads at startup
    (`cw-feed-config.mjs`: the cw poll interval and scheduler tick); `readEditorState` also sends the editor the
    `overrides` map {setting path: {env, value}} so it can mark them;
    `keybindings-config.mjs` reads the config's `keybindings` block for the server (the effective shortcuts, and
    the problems `/api/launchers` reports as warnings) and holds `startupKeybindings`, the one read that fixes the
    main process's shortcuts until a restart; the validator and `readEditorState`'s
    `effectiveBindings` use the same rules, `resolveKeybindings` in `public/lib/keybindings.js`;
    `server-config.mjs` loads the independent server-command allowlist.
  - `errors.mjs` narrows `unknown` JSON and caught errors (a leaf module);
    `ports.mjs` picks the desktop window's stable port and parses the port switches (`COCKPIT_DESKTOP_PORT`, `COCKPIT_REMOTE_DEBUG_PORT`); `preflight.mjs` checks tmux,
    python3, claude and the Electron binary before the window opens (read-only; it is also imported by
    `launcher-boot.mjs`); `electron-repair.mjs` is the one side effect, run by `bin/cw-cockpit.mjs`
    on a launch that has a terminal: it runs Electron's own installer when the binary is missing (every fresh install)
    (never for `--check`, with an override dir, or with `CW_COCKPIT_NO_AUTO_INSTALL` set); `shell-env.mjs` merges the login shell's PATH in
    when started from the Dock (macOS gives GUI apps a bare PATH) and gives macOS a UTF-8 locale (no LANG
    there, so `pbcopy` in a pane would write Mac Roman); `launcher-install.mjs` is
    `cw-cockpit --install-launcher` (a renamed copy of Electron.app on macOS, a .desktop entry on
    Linux); `launcher-boot.mjs` is what that app's generated stub asks before opening the window. `assets/` holds the icon; `scripts/make-icon.py` rebuilds it from `assets/icon-art.txt`.
  - Electron: `main.mjs` (window, wiring), `main-actions.mjs` (the table of
    `scope:"main"` shortcut actions: quit, restart, zoom, paste...), `desktop-menu.mjs`
    (the native menu), `window-controls.mjs` (the app-drawn minimize / maximize / close
    buttons' IPC and the window-state push), `ipc.mjs` (the page -> main door),
    `desktop-theme.mjs` (the page's theme choice -> `nativeTheme.themeSource`, plus the Linux
    `gsettings` fallback for a desktop Electron cannot see is dark; injectable runner),
    `desktop-power.mjs` (the page's keep-awake decision -> one power-save blocker, released when
    the page goes away), `desktop-capture.mjs` (whether the page is recording a shortcut: main's key handler and the
    menu's accelerators stand aside, until the recording ends or the page goes away), `exit-guard.mjs` (quit, restart and every window close first ask the page about unsaved
    config-editor changes, with a timeout so a wedged page cannot stop Ctrl+Q) and
    `desktop-preload.cjs` (the `window.CockpitDesktop` bridge).
    `main-actions.mjs` and `desktop-menu.mjs` import `public/lib/shortcuts.js`, so
    that file is `tsc --strict` too.
    **Every page -> main channel goes through `onFromPage` in `ipc.mjs`**: it accepts a
    message only from our own window's webContents AND from a frame whose parsed origin
    is the cockpit's own (never a string prefix), then the handler validates its
    arguments. Register nothing else on `ipcMain`; a new channel is one `onFromPage` call
    plus a unit test of its rejection paths. The same file decides which URLs may leave
    the window (`isWebUrl`: http and https only).
- `preview-render.mjs`, `preview.mjs`, `preview-api.mjs`: the read-only file preview. The renderer
  (sanitize-html plus marked, a CSP-first document, a renderer registry), the contained file read
  (realpath containment and an extension check on the resolved path, a 2 MB cap, `PreviewError` with
  typed codes), and the `/api/preview` handler (`sendJson` injected, as in `servers-api.mjs`).
- `notes.mjs`, `notes-api.mjs`: scratch note files (the folder comes from config `notesDir`, names
  from the allowlist in `public/lib/notes.js`; a save states the version it was based on, and a file
  changed elsewhere answers 409) and `/api/notes/read|save`. `files-api.mjs` wires them and the
  preview into the server. `cw-run.mjs` runs one `cw` read command for the feed.
- `public/`: the front end. Native ES modules, no bundler, no framework. The server
  serves it at `/m/<token>/<path>` (`.js` and `.css` only, realpath-contained in
  `public/`), so relative imports inherit the per-run token. `public/index.html` is
  the only HTML and loads `styles/*.css` and `app.js`.
- `test/*.test.mjs`: node unit tests (`pnpm test`). `test/e2e/*.e2e.mjs`: Electron
  end-to-end tests (`pnpm test:e2e`). `test/external/*.external.mjs`: tests of behaviour
  we rely on but do not own (`pnpm test:external`), which the merge gate does not run (see
  [The external tier](#the-external-tier)). `test/fixtures/` are captured cw output.

## Front-end module map

Dependency direction: **`lib/` <- `core/` <- `features/` <- `app.js`**. A layer
imports only itself and the layers to its left. `scripts/check-layering.mjs` enforces it.
- `public/lib/` pure logic. No DOM, no `state`, importable from node.
  - `layout.js`: layout-tree shape, serialize and clean saved specs, pane keys.
  - `sessions.js`: status vocabulary, ranking, ticket views over `claude agents` rows.
  - `shortcuts.js`: the shortcut registry (below), `shortcut-keys.js`: its accelerator parsing,
    event normalisation and protected-key rules. Both are pure lib, so Electron imports them too.
    `keybindings.js`: the effective shortcuts once the operator's overrides are applied, and the one
    set of rules for what an override may be. For the editor: `key-capture.js` (what a key press means while
    recording), `keybinding-edit.js` (changes to the block, one platform at a time), `keybinding-rows.js` (names,
    labels and problems per row, and which app shortcuts wait for a restart). `shortcut-ids.js`: the list of shortcut ids, generated
    (the generator also writes the same list into `config.schema.json`, as the ids `keybindings` allows).
  - `resume.js`: the words on an ended terminal's banner and the `ended` entry check.
  - `input-buffer.js`: keystrokes typed while a terminal's socket is connecting (bounded, ordered,
    drained on open; once it refused input it refuses until drained or cleared, so a gapped stream is never replayed).
  - `kinds.js`: pane kinds (`tmux`, `claude`, `preview`; `isPaneKind` is the one validity check),
    session purposes and `isServerTerminal`, shared with
    `launcher.mjs`. `events.js`: page event names. `identifiers.js`: the id and environment-name
    rules, shared with `launcher.mjs` (a test pins them to both JSON schemas). `config-hints.js`:
    editor field hints read from the schema descriptions the server sends. `list-keys.js`
    (`navigateKey`: where an arrow, Home or End leads in a menu, tablist or listbox; wrap or clamp is an
    option) and `values.js` (`isObject`, `plural`) are the small shared helpers: use them instead of
    writing the same few lines again.
  - `tab-order.js`: wrapping next/previous index, Ctrl+1..9 "go to tab" maths, the clamped `shiftIndex` and the
    tab-drag `dropIndex`.
  - `preview-links.js`: pure detection of printed `.md`/`.markdown`/`.html`/`.htm` paths in terminal
    output (`findPreviewLinks`, `resolvePreviewPath`). `preview-problems.js`: the user text for each
    typed preview refusal, with one default for unknown codes.
  - `move-menu.js`: the entries of the pane "⋯" menu and the tab context menu (`paneMenuModel`,
    `tabMenuModel`). `layout.js` also holds the pane-move geometry: `dropZone`, `edgeSplit` and the pointer
    surgery `unlinkLeaf` / `swapLeaves`.
- `public/core/` shared plumbing. May touch the DOM and `state`; imports no feature module.
  - `state.js`: the one shared mutable state object (no cross-module `let`).
  - `dom.js`: the registry of the page's fixed elements by id (including ones that belong to one
    feature, such as the tree list and the Servers drawer: they are `index.html` ids, looked up once
    here, not feature logic), the tree-collapsed body class, `el()`, `icon()`, `tabBox()` (one tab: dot, label and close button), `ownTabs()` (attach tab
    buttons to a tablist with aria-owns), `reportError()` (launch and tree errors, overwritten by polls and launches),
    `showRestoreNotice()` (why saved panes did not come back; stays until dismissed). Feature-specific lookups of elements a
    feature creates itself stay in that feature.
  - `fonts.js`: `loadMonoFont()`, awaited once in `app.js` before any pane exists, so xterm measures
    its cell from the bundled monospace face and not the fallback. The face is
    `public/fonts/monaspace-neon-var.woff2` (OFL 1.1, unmodified: its license sits beside it),
    declared in `styles/fonts.css` and named in the `--font-mono` token. Fonts are served like
    modules (token-gated, realpath-contained, `.woff2` in the allowlist in `static-modules.mjs`).
  - `long-press.js`: `onLongPress(target, handler)`, the touch stand-in for right-click, with one
    delay (`LONG_PRESS_MS`) for the tree and the split buttons.
  - `api.js`: token-carrying `getJson` / `postJson` / `ptyUrl`. `store.js`: safe `localStorage` and
    `KEYS`, every storage key the page uses.
  - `workspace.js`: session to workspace-directory mapping.
  - `pane-kinds.js`: the pane-kind registry (`registerPaneKind`, `paneKindDef`). A feature registers how its
    kind restores, so `persistence.js` restores it without importing the feature. Imports nothing.
  - `launch-inputs.js`: the shared modal that collects typed values for launcher argument templates.
  - `confirm.js`: a yes/no question in the same modal (`confirmDialog`), the safe answer focused.
    `host` mounts the question inside an open modal, whose own key listeners then still see the keys.
- `public/features/` one concern per file. May import lib, core and other features.
  - Layout and sessions: `panes.js` (one terminal pane: xterm, WebSocket, focus; uses WebGL when available and falls back to the DOM renderer if initialization or the GPU context fails; `sendInput` and `showBanner` are how anything writes to or messages a pane),
    `splits.js` (split nodes, dividers), `tabs.js` (tabs, opening sessions),
    `tab-groups.js` (per-directory collapsible groups; its fold state is private, use its
    functions, among them `groupTabsOf` and `moveTabInGroup`, the in-group reorder),
    `tab-overflow.js` (scroll arrows and wheel on the tab strip), `tab-rename.js` (the inline name field),
    `tab-close.js` (the operator's close: warns about running processes, ends the terminals, then `closeTab`;
    outside the import cycle), `persistence.js` (save and restore layout),
    `resume.js` (ended terminals: keeps each pane's ended state in line with the terminal poll and
    resumes on a banner press; it listens for `RESUME_REQUEST_EVENT` and `TERMINALS_POLLED_EVENT`
    from `lib/events.js`, as `preview.js` does for its event, and only `app.js` imports it; `panes.js`
    owns the one transition, `setEnded`).
  - Preview: `open-file.js` prompts for a workspace path. `preview-link-at.js` finds the printed path under a click. `preview.js` manages the read-only
    pane (sandboxed frame, plain text source, polling, `openPreview`, the page
    event `cockpit:preview-open` that Ctrl-click dispatches). Nothing in the import cycle imports it,
    so it sits outside the cycle; it is opened by that page event, not by an import.
  - Notes: `notes.js` (the scratch note pane kind: editor, autosave, conflicts, copy; opened by
    `NOTE_NEW_EVENT`, so like `preview.js` it sits outside the import cycle).
  - Moving: `pane-move.js` (move a pane to a new tab, beside another pane, into another tab, or swap it;
    re-parents the pane's element and never disposes it), `move-menu.js` (the `⋯` and tab context menus,
    drawn with `showActionMenu` from `menu.js`), `pane-drag.js` (pointer drag of a pane header or a tab, with
    the drop mark). All three are outside the import cycle: only `app.js` imports them.
  - Sources and panels: `polling.js` (the three polls), `rail.js` (cw and Claude list),
    `tree.js` (workspace tree), `servers.js` (Servers drawer), `lan-status.js` (its LAN line;
    outside the import cycle), `keybar.js` (phone key bar).
  - Launching: `launch.js` (start sessions, split with a new one), `menu.js` (the launcher menu).
  - Appearance: `theme.js` applies `appearance.theme` as the root's `data-theme` (absent for "system"),
    tells the desktop shell, re-colours open terminals (`core/term-theme.js` reads the `--term-*` tokens) and
    announces `THEME_CHANGE_EVENT` (previews and the board follow; the board has its own observer).
    `appearance.js` applies the configured font and terminal size as the `--font-mono` /
    `--font-term` custom properties on the root and to open terminals, and hands the theme to `theme.js`. `lib/appearance.js` holds the
    shared rules (font name, size range), the editor's problems and the CSS values; the server's
    `appearance.mjs` (the block for `/api/launchers`) and the editor's validator use it too.
  - Desktop: `exit-request.js` (answers main's "anything unsaved?" question before the app leaves),
    `desktop-chrome.js` (the app-drawn title row: menu buttons and window buttons), `desktop-actions.js`
    (app-scope shortcut actions; the native menu's actions enter here), `keyboard.js`
    (the one capture-phase key dispatcher).
- `public/app.js`: wiring only. Imports each feature's `init*` and calls it. No logic.
- `public/features/config-editor/`: the launcher and server-command editor (a list plus a form for
  the selected item), opened with `openConfigEditor({ mode: "launchers" | "servers", returnFocus })`
  from the gear, the launch menu, the Servers panel and the `edit-launchers` / `edit-servers`
  actions. `index.js` builds the dialog and owns closing; `state.js` is the editor state, `createEditorState` (document,
  selection, validation verdict; no DOM or network); `sync.js` talks to `/api/config` and
  `/api/server-config`; `list.js` and `detail.js` draw the two sides; `general.js` draws the General form
  from the schema (a text input or select per setting, the Advanced group, the few named custom widgets);
  `keybindings-table.js` is the custom widget for `keybindings`, painted from the document: `keybinding-row.js` is one
  shortcut's row, `key-capture.js` records a key on its button (one recording at a time; while it runs `state.capturing`
  makes `keyboard.js` stand aside and `setCaptureActive` does the same in main);
  `lan-interface.js` is the one for `lan.interface`: a choice among the live network interfaces;
  `env-mark.js` is the "$" marker and its tooltip for a setting an environment variable overrides;
  `fields.js` holds the shared form pieces (buttons, labelled fields with errors, the Advanced disclosure,
  environment rows). `lib/config-schema.js` reads the schema into fields (`settingsLayout`, `settingFields`)
  and holds the typed text-to-value and validation rules both the editor and the server use. **A setting is a
  schema property**: `test/config-schema.test.mjs` fails when a property is neither drawn generically nor
  declared hand-written (`CUSTOM_EDITORS`, collections), when the server source reads a `COCKPIT_*` name
  that is neither an `x-env` nor on the explicit env-only list, and when a setting is not validated. The
  pure parts live in `lib/config-doc.js` (read, write and edit the document), `lib/config-problems.js`
  (place the server's problem strings on fields, and check environment rows and keybindings as they are edited)
  and `lib/command-line.js` (argument tokenization and the "Will run:" quoting).
- `public/styles/`: `tokens.css` (the only home of raw values), `base.css`, then one
  file per component (`tabs.css`, `panes.css`, `sidebar.css`, `tree.css`, `menu.css`,
  `menubar.css`, `servers.css`, `keys.css`, `move.css` (the drag drop mark), `responsive.css`, and `controls.css`: the shared glyph button
  `.iconbtn` (+ `-close`, `-boxed`), the shared `.menu`; `base.css` has `.sr-only`; the config editor has four, split to
  stay under 400 lines: `config-editor.css` (frame, header, footer), `-list.css`, `-form.css`, `-keys.css`).
  A new CSS file needs a `<link>` in `index.html`.

## Where new code goes

- **Pure logic** (decisions, parsing, ordering, layout maths): `public/lib/<name>.js`
  plus a node unit test `test/<name>.test.mjs`. If it can be written without the DOM,
  it must be. This is what keeps features testable without a browser.
- **A DOM feature**: `public/features/<name>.js` exporting `init<Name>()`, called from
  `app.js`; its styles in `public/styles/<name>.css` linked from `index.html`; at least
  one e2e flow in `test/e2e/<name>.e2e.mjs`.
- **A key binding**: `public/lib/shortcuts.js` only: add one `SHORTCUTS` entry
  (`id`, `label`, `menu`, `keys: {linux, mac}`, `scope`; optional `alternates` are extra
  bindings for the same action, never shown, e.g. Ctrl++ and the numpad for zoom), then run
  `node scripts/generate-shortcut-ids.mjs` (a test fails until you do; it writes `shortcut-ids.js` and the id list in `config.schema.json`). The menu, both dispatch
  paths, the terminal pass-through and the Help text are generated from it, and its
  unit test rejects duplicates and shadowed terminal keys (`violatesProtectedKeys`).
  **The registry holds the defaults; `state.shortcuts` is the live table** in the page: `withMainKeys` puts in
  the main-scope keys main started with (`mainBindings` from `/api/launchers`), then `withAppKeys` the app-scope
  keys of the config's `keybindings` as it is now (`effectiveBindings`), leaving out a key main still holds. `keyboard.js` and `panes.js` match against it. Two things replace it: `refreshLaunchers()`
  (page load, the launcher menu, a config save) and the launcher editor's load, which dispatches
  `BINDINGS_LOADED_EVENT`. The Help dialog in main reads the file through `readLiveShortcuts`
  (`keybindings-config.mjs`) each time it opens. Main's own dispatch, the native menus and `mainBindings` all use
  `startupKeybindings`, one memoised read shared by main and its in-process server, so they cannot disagree; it
  logs one warning for what it refused. Main-scope changes therefore need a restart, not a page -> main channel
  (the one message about shortcuts, `cockpit:capture-active`, carries no keys).
  There are **two dispatch paths, one registry** (D-14): `scope:"main"` entries (quit,
  restart, zoom, reload, devtools, edit commands) run in the Electron main process from
  `before-input-event` via `main-actions.mjs`, so they work even if the page is wedged;
  `scope:"app"` entries run in the page: `keyboard.js` matches the key and calls
  `runAppAction` in `desktop-actions.js`, where you add the `case` for the new id.
  Menu items show their accelerator with `registerAccelerator: false`, so exactly one
  path fires per keypress. macOS ignores that option and registers what it shows, so there `desktop-menu.mjs`
  gives app-scope items no accelerator: a registered one would outlive a live rebind. xterm's key handler in `panes.js` lets every registered
  shortcut through. Keys internal to a focused widget under a standard ARIA pattern
  (arrows in a tablist, a divider or a list; Esc and Enter on the focused control) are
  not app shortcuts and stay with that widget, as `splits.js`, `servers.js` and
  `menu.js` do today (and Ctrl+S inside the modal config editor dialog); they must never intercept a protected terminal key (see
  UX-CONVENTIONS.md). The one gesture-scoped exception is the drag-cancel Esc in `pane-drag.js`: a
  window-capture handler live only while a pointer drag is active, the keyboard half of that gesture, never
  registered as a shortcut; outside an active drag Esc is never touched (UX-CONVENTIONS.md, Keyboard).
- **A raw value** (colour, `font-size` px, `z-index`, shadow): `public/styles/tokens.css`
  only, then reference it with `var(--name)`. If no token fits the role, add one there
  and use it. JS may write inline geometry (`left/top/width/height/transform/flex-basis`
  and CSS custom properties) and nothing else; toggle a class for everything visual.
  JS that needs a token value reads it with `getComputedStyle(...).getPropertyValue("--font-term")`.
- **Shared state**: a field on `state` in `core/state.js`. Module-private state stays
  private in its own file.
- **Server behaviour**: the root `*.mjs` modules, `tsc --strict` clean, with a node test.
- Never put anything secret under `public/`; the token holder can read all of it.

## The gates

`scripts/ci-local.sh` is the merge gate and CI runs the same script. It fails fast and
names the step. What each step protects:
- `no suppression comments`: a suppressed checker is a disabled instrument. No
  `@ts-ignore`, `biome-ignore`, `# noqa`, `# type: ignore`, ... without operator approval.
- `size budget`: every source file <= 400 lines. `scripts/size-budget.json` lists the
  files that were already over; each may only shrink (compared with the merge base),
  and a file that drops under 400 must be removed from the list. New files get no
  exemption: split by responsibility.
- `ratchets`: `test/e2e/axe-allowlist.json` may only lose entries relative to the merge
  base. Fix the violation and delete its entry; never add one without operator approval. No number in
  `scripts/e2e-budget.json` may rise and no entry may be removed (see `e2e time budget`).
- `design tokens`: raw colours, `font-size` px and `z-index` numbers only in
  `tokens.css`; inline JS styles limited to geometry (`scripts/lib/design-tokens.mjs`,
  `css-scan.mjs`, `js-scan.mjs`).
- `layering`: the direction rule above.
- `import cycles`: strongly connected components among `public/features/**/*.js`, recorded by size
  in `scripts/import-cycles.json` (`{"cycle-1": 10}`: the largest cycle has ten modules). The file
  may only lose entries or lower counts relative to the merge base, and the code must match it: no
  new cycle, no cycle that grows, and a cycle that shrinks must be lowered in the file.
  `node scripts/check-import-cycles.mjs --list` prints the modules of each cycle.
- `external tier`: the gate runs no external test, and the external tier imports no gate-only kit
  (`scripts/lib/external-tier.mjs`). It follows the `package.json` scripts the gate runs, including the
  lifecycle scripts of `pnpm install`. It fails closed: every `node --test` target the gate reaches must
  be a literal `.mjs` path or `<dirs>/*<suffix>.mjs`, and a `pnpm`, `npm` or `node` form it does not
  know is a problem. So are arguments after a followed script name, and a `$(...)` or backtick
  substitution outside single quotes and comments whose lines name one of those three.
- `uv lock`, `biome` (warnings are errors), `tsc` (baseline over all JS), `tsc --strict`
  (root `*.mjs`), `ruff`, `mypy --strict`: static correctness.
- `install: electron binary`: fetches the Electron binary so the first e2e launch is not
  racing a download inside its timeout.
- `tests` (`pnpm test`): node unit tests, including the gate scripts' own tests.
- `e2e` (`pnpm test:e2e`): the real Electron app, hermetic (below), with an `axe-core` scan; serious or critical
  WCAG 2.x A/AA violations not on the allowlist fail it. `scripts/run-e2e.mjs` picks how many files run at once from
  the CPU count (`COCKPIT_E2E_CONCURRENCY` overrides). Its output ends with a timing report
  (`scripts/e2e-timing-reporter.mjs`): wall time and app launches per file, the ten slowest files and the run's
  total. The same numbers go to `test-results/e2e-timing.json`.
- `e2e time budget`: compares that total with the budget in `scripts/e2e-budget.json` plus its tolerance (`total_ms`
  is a measured run with no margin, `tolerance_pct` the allowance for noise). Report only: over it warns (kept
  report-only in #125).
  - **Entries** are per kind of machine and record where they were measured: `local`, and optionally `actions`, used
    when `GITHUB_ACTIONS=true` (if absent, `local`). Only a run at its concurrency is judged; no scaling to core count.
  - **Both numbers only shrink.** Time for a new e2e flow is paid from the tolerance; never raise either number. Work
    that makes the suite faster lowers the budget and may lower the tolerance. **Bad input is never a pass**: a failed
    or partial run, no run-level `test:summary` event or a bad budget exits 2. Supported Node: `>=22.12` (`engines`).

**The Actions job** (`.github/workflows/ci.yml`) runs the same script. Its `timeout-minutes` is 45: 1.5 times the
whole gate on 2 emulated CPUs and 8 GB (26.9 min, on a busy host) plus 3 min assumed for setup, rounded up to
5 min. Actions run 51408039128, attempt 2 (2026-12-28; 4-CPU runner, e2e concurrency 2) took about 17.9 min in
the gate (e2e 1,036 s) and 18.5 min for the job. It failed at the e2e step with all 308 tests run, so only the
budget report step is missing from that time. If the gate slows, measure again and change the figure in
`test/ci-workflow.test.mjs` with the workflow. The job caches the Electron zip (pnpm and uv are cached by their
setup actions) and prints `test-results/e2e-timing.json` after the gate. The budget has no `actions` entry yet:
add one only from a real run, because it can never be raised or removed.

### The external tier

A test that runs no line of ours and asserts external behaviour our code relies on belongs here
(the test audit's `demote` verdict, `docs/rfcs/0002-test-audit.md`; D-1 of RFC 0002). It is still
checked, outside the merge gate.
- **Where and what name**: `test/external/<name>.external.mjs`, directly in that folder, so neither
  the unit nor the e2e glob can match it. Helpers only external tests use may sit beside it under
  other names.
- **Run**: `pnpm test:external`. The files run one at a time, since some launch Electron. Those need
  what the e2e suite needs: Xvfb, a window manager, `xprop` and the Electron binary.
- **Gate-only kit, which the tier must not import, directly or through other modules**:
  `*.test.mjs`, `*.e2e.mjs`, `test/e2e/a11y-kit.mjs`, `test/e2e/axe.mjs` and `scripts/**`. The launch
  kit (`harness.mjs`, `flows.mjs`, `display.mjs`, `launch-env.mjs`, `temp-home.mjs`, `terminal-keys.mjs`) is allowed.
- **Worked example**: `test/external/preflight.external.mjs` (the Electron package has no install
  script). `colour-scheme.external.mjs` and `debug-switch.external.mjs` are examples that launch
  the cockpit.
- **Schedule**: `.github/workflows/external-tier.yml` runs the tier weekly and on manual dispatch. A
  failed run opens one issue, or comments on the open one, found by the marker on the first line of
  its body. A passing run touches nothing, so a person closes the issue. The workflow repeats the
  install steps of `scripts/ci-local.sh`, so a new runtime need of the tier must be added there too.

### The e2e harness

`test/e2e/harness.mjs` (launch and cleanup; it re-exports the terminal helpers, and keeps
to the 400-line budget by delegating: `display.mjs` is Xvfb, the window manager and process
helpers, `temp-home.mjs` the temp workspace, configs and stubs, `launch-env.mjs` the app's
environment, `terminal-keys.mjs` the keyboard helpers; add new helper families as their own module): `launchCockpit({ workspaceDirs, launchers, servers, cwFixtures, stubs, missing, env })` (`stubs` replaces a stub command such as `claude` with a suite's own script; `missing: ["cw"]` makes a tool really absent: no stub, and PATH is a mirror of links without it; `env` adds a suite's own switches) starts a
private Xvfb with a window manager (`icewm`, else `openbox`), a temp workspace, temp
launcher and server configs, its own tmux socket, a temp Electron storage dir
(`COCKPIT_USER_DATA`), a temp session-records file and Claude session dir (`COCKPIT_SESSION_RECORDS`,
`COCKPIT_CLAUDE_SESSIONS`) and port 0. It returns `{ app, page, root, configPath, sessionRecords,
claudeSessions, tmuxSocket, tmux(args), shot(name), waitForTerminal(re), close() }`.
`claude` and `cw` are failing stubs, so your real sessions never appear. Other helpers:
`assertAccessible(page, label)` in `test/e2e/axe.mjs` (allowlist entries are per label; the list is empty);
`axNodesWithRole(page, role)` in `test/e2e/ax-tree.mjs` reads Chromium's accessibility tree (parentage after
`aria-owns`); `a11y-kit.mjs` is the sweep run by `a11y.e2e.mjs` (light) and `a11y-dark.e2e.mjs` (dark);
`waitForPrompt(c)` in `flows.mjs` waits until a terminal has drawn output (input typed earlier is dropped);
`sessionOf(c)` in `flows.mjs` is the one tmux session's `=name:` target;
`focusTerminal(page)` / `pressInTerminal(page, keys)` in the harness. Playwright's
`page.keyboard` dispatches through CDP, which never reaches the window's
`before-input-event`: to test a `scope:"main"` shortcut send it with
`pressNativeKey(app, "Control+Q")` (webContents.sendInputEvent). Always `close()` in
`after`; to observe the app quitting wait on `app.process()` `exit`, not Playwright's
`close` event (tmux keeps the stdio pipes open).

`c.shot("name")` writes `test-results/<test-file>/<name>.png` (git-ignored). Screenshots
are review artifacts, not assertions: **Read every one your change touched** and
describe what you see. They do not prove keyboard behaviour or accessible semantics;
assert those in the test.

## Adding a feature, end to end

1. Read [DESIGN.md](DESIGN.md) (principles and checklist) and
   [UX-CONVENTIONS.md](UX-CONVENTIONS.md). Write down the user-visible acceptance
   criteria and which conventions apply.
2. Find what already exists: components in `core/dom.js` and `features/`, roles and
   spacing in `tokens.css`, terminology in the current UI. Reuse before inventing;
   extend a shared rule rather than adding an isolated style.
3. Write the e2e flow first (`test/e2e/<name>.e2e.mjs`; copy `test/e2e/boot.e2e.mjs`
   as the template): drive the feature as a user
   (clicks and keys), assert the outcome, call `assertAccessible` on any new surface
   and `c.shot()` on each state worth reviewing. Put pure decisions in `lib/` with a
   unit test written first. Run it and watch it fail for the right reason.
4. Implement in a new module: `features/<name>.js` + `styles/<name>.css`, wired from
   `app.js`. Tokens only. Keep every file under 400 lines.
5. Run `pnpm test:e2e`. Read the screenshots. Fix what you see, including things the
   test did not assert.
6. Run `scripts/ci-local.sh` until it prints `GATE PASSED`.
7. Report what you verified (flows, keyboard, screenshots read, widths) and what you
   could not (see the gaps below), as AGENTS.md requires.

## Known gaps in the gates

These holes are accepted and recorded. They are not permission to exploit them.
- **Token gate (false positives and misses).**
  - False positives: `rgb(from var(--x) ...)` relative colours and `filter: url(#x)`
    are flagged; a hex-shaped word in prose such as "#404" is flagged.
  - Misses: a `px` line-height inside the `font` shorthand; colours in SVG attributes
    and other attribute values; CSS system colours (`Canvas`, `ButtonText`, ...);
    `z-index: calc(...)`; style aliasing through an object literal, a return value or a
    ternary; `.style` and its property split across whitespace or a newline; quoted or
    computed `fontSize` keys.
  - The JS scanner decides what is a regex literal heuristically.
- **Ratchets.** A ratchet file that is absent at the merge base is created freely
  (bootstrap), so on a long-lived branch a count could rise before the first merge.
- **External tier check.** It does not follow shell scripts the gate calls, a command held in a
  `bash -c` string or a variable, or a runner other than `pnpm`, `npm` and `node`. It reads every
  target from the repository root, so a `cd` before `node --test` is not tracked. Computed imports
  in gate files are not checked.
- **E2E.**
  - `claude` and `cw` are stubbed, so their success paths are not exercised end to end.
  - Xvfb + icewm is not GNOME or KDE: window-edge resize and real window-manager
    behaviour are unverified.
  - macOS is unverified (no Mac in the loop).
- **Structural debt.** Ten feature modules form one import cycle: `launch`, `menu`, `panes`,
  `persistence`, `polling`, `rail`, `servers`, `splits`, `tabs` and `tree` (all under
  `public/features/`). It works only because the imports are used at call time, not at module
  load. Do not add a load-time use inside that cluster, and do not add imports to it: the
  `import cycles` gate fails if it grows. The fix is a small event or registration seam in
  `core/`; it needs a ticket, not a drive-by. `pane-move.js`, `move-menu.js` and `pane-drag.js` import
  cycle members but nothing in the cycle imports them (only `app.js` does), so they do not grow it.
- `public/` and the tests are checked by baseline (non-strict) `tsc` only; strict typing is tracked in #4.

## §7 Principles

Use these rules when reviewing a feature plan.
- Keep server behaviour in root `*.mjs` modules. Check them with strict TypeScript
  and cover the behaviour with a Node test. See [Where new code goes](#where-new-code-goes).
- Keep pure logic in `public/lib/` importable from Node. Each layer imports only
  itself and the layers to its left in the [front-end module map](#front-end-module-map).

## §8 Anti-patterns

- Putting secrets under `public/` exposes them to every token holder.
  See [Where new code goes](#where-new-code-goes).
- Reading the DOM or shared application state from `public/lib/` breaks the
  [layer boundary](#front-end-module-map).
- Adding a module to the existing import cycle grows a known exception.
  See [Known gaps in the gates](#known-gaps-in-the-gates).
