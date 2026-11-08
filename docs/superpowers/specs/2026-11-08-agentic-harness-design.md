# Agentic harness + UX wave 1 — design

**Status:** approved by operator 2026-11-08 (ideate, Survey path, Exit 3).
**Branch:** `feat/agentic-harness`

## Problem

cw-cockpit is built mostly by AI sessions with no shared taste and no enforcement.
The UI lives in two oversized files (`public/app.js` ~1.9k lines,
`public/config-dialog.js` ~1.2k) plus ~270 lines of CSS inline in `index.html`
with values copy-pasted everywhere. Nothing verifies keyboard behaviour,
accessibility, or rendered layout, so each session invents its own style and
regressions are invisible. The operator wants to "fire features in" and have
modularity, reuse, stability, consistency and accessibility _enforced_, not
remembered.

Concrete operator-reported defects (this wave):
1. Tab bar overflow shows a raw scrollbar; no overflow arrows.
2. Tab groups never fold; crowding grows without bound.
3. Focused-pane outline is drawn inside the terminal and hides the last row
   (Claude's status line).
4. Window min/max/close buttons look foreign (Electron's generic overlay
   buttons from the parked one-row title bar commit).
5. App shortcuts (Ctrl+Q, Ctrl+Tab, …) are swallowed while a terminal has
   focus; Ctrl+Tab doesn't exist at all.
6. Config editor is one undifferentiated long form.
7. Dev loop: operator closes and relaunches constantly; no one-key restart.

## Design

### Harness (the enforcement layer)

All enforcement lands in `scripts/ci-local.sh`, the existing single merge gate.
- **Module layout.** Front-end becomes native ES modules under `public/` (no
  bundler): one module per concern (tabs, panes/layout, workspace tree, context
  menu, servers drawer, keyboard/shortcuts, storage, desktop chrome, config
  editor pieces). CSS moves out of `index.html` into `public/styles/` —
  `tokens.css` (the only place raw values live), `base.css`, and one file per
  component. The server's static allowlist gains a single contained route for
  `public/` modules and styles (realpath-contained, extension-allowlisted).
- **Size budget gate.** `scripts/check-size-budget.mjs`: every source file
  ≤ 400 lines. Existing over-budget files are recorded in a ratchet file with
  their current line counts; a ratcheted file may shrink, never grow; new files
  get no exemption.
- **Design-token gate.** `scripts/check-design-tokens.mjs`: outside
  `public/styles/tokens.css`, CSS and JS may not contain raw colours (hex,
  `rgb(`, `hsl(`), raw `font-size` px values, or raw `z-index` numbers; inline
  `element.style.*` writes are allowed only for computed geometry
  (left/top/width/height/transform/flex-basis and CSS custom properties).
- **Shortcut registry.** One data module (`public/lib/shortcuts.js`, plain ESM,
  importable by both the browser and `desktop-menu.mjs`) is the only place a key
  binding is defined. The Electron menu accelerators, the in-page dispatcher,
  the terminal pass-through list and the Help → Keyboard Shortcuts text are all
  generated from it. A unit test fails on duplicate bindings or a binding that
  shadows a protected terminal key (see UX conventions).
- **End-to-end gate.** `playwright-core` driving the real Electron app
  (`_electron.launch`, no browser download) plus `axe-core` injected into the
  page. Hermetic: temp workspace root, `COCKPIT_CONFIG`/`COCKPIT_SERVER_CONFIG`
  pointing at temp files, a unique `COCKPIT_TMUX_SOCKET` per run, port 0. Runs
  under `xvfb-run` when no display is present. Tests cover the flows in the UX
  conventions doc; every test saves a screenshot under `test-results/`
  (gitignored) for human/agent review. Axe runs on the main window and with the
  config editor open; any violation at `serious`/`critical` fails the gate.
- **Agent guidance.** `ARCHITECTURE.md` (module map, where new code goes, how
  to add a feature end to end), `UX-CONVENTIONS.md` (below), a project skill
  `.claude/skills/ui-change/` that encodes the change loop (read DESIGN +
  UX-CONVENTIONS → reuse components/tokens → add/extend e2e → run gate → inspect
  screenshots → report), and a `ux-reviewer` project agent. `AGENTS.md` and
  `CLAUDE.md` point at all of it so Codex/GPT sessions get the same contract.

### UX conventions (acceptance criteria for this wave and every later one)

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

Window chrome:
- One app-drawn top row: menu buttons, drag region, and app-drawn minimize /
  maximize-restore / close buttons using the app's tokens and focus styles
  (Linux/Windows). macOS keeps native traffic lights.
- Double-click on the drag region maximizes/restores.

Panes:
- Focus indicator never overlaps terminal content: the terminal's rows are
  fully visible in both focused and unfocused panes.

General: visible focus on every control, 24×24 px minimum targets, WCAG 2.2 AA
contrast, focus returns to the invoking control when a dialog/menu closes.

### Config editor — list + detail

- Left: list of launchers (and, in the servers mode, server commands). The
  default launcher is marked with a star and labelled "default". Reorder with
  Move up/down buttons (and Alt+↑/↓ when the list item is focused). Add /
  duplicate / remove from the list header.
- Right: a short form for the selected item, fields exactly as the schemas
  define them (`config.schema.json`, `server-config.schema.json`): Name
  (`label`), Command (`command`: program + argument rows, or "Login shell" for
  `null` on launchers), and for server commands the `path`. `id` (required,
  pattern-constrained) is derived from the name on create and editable under
  "Advanced"; duplicates get a unique `-2`, `-3`… suffix. Environment variables
  (`env`) live under "Advanced" too. Launchers have no working-directory field
  (they run in the directory they were launched from).
- A live "Will run:" line shows the exact argv that will execute.
- Validation stays schema-driven (`config-editor.mjs`, the server's
  validation); errors render next to the field and as a count in the footer.
- Save / Revert / Close in a footer; unsaved changes are indicated and closing
  with unsaved changes asks for confirmation. Esc closes (with the same guard).
- Built only from shared components and tokens.

## Handoff Brief

**Authored:** 2026-11-08 at 637ebe3
**Exit:** 3 in-session

### Decisions

- **D-1 — Native ES modules, no bundler.** Rationale: zero new build step, the
  server already serves static files, keeps the two-week dependency rule cheap.
  Reverses at: never this wave.
- **D-2 — Size budget 400 lines/file with a shrink-only ratchet for existing
  files.** Rationale: forces modularity for new code without a big-bang rewrite
  of the server modules. Reverses at: plan review if 400 proves unworkable for a
  cohesive module (then raise the global number, never add a per-file exemption
  for new code).
- **D-3 — Raw design values only in `public/styles/tokens.css`, enforced by a
  script.** Rationale: the operator cannot police consistency; a gate can.
  Reverses at: never.
- **D-4 — One shortcut registry drives menu, dispatcher, terminal pass-through
  and help text.** Rationale: shortcuts were defined in three places and drifted.
  Reverses at: never.
- **D-5 — App shortcuts beat the terminal; protected terminal keys are never
  bound.** Rationale: matches VS Code / GNOME Terminal convention; Ctrl+Q (XON)
  is unused in practice. Ctrl+- costs readline undo (^_) — same trade GNOME
  Terminal makes. Reverses at: operator objection.
- **D-6 — E2E via playwright-core `_electron` + axe-core, hermetic, run by
  `ci-local.sh`.** Rationale: drives the real desktop app (where the shortcut and
  chrome bugs live) without a browser download; axe makes accessibility a gate.
  Reverses at: if `_electron` cannot drive Electron 45 — fall back to driving the
  server in Electron's own Chromium via CDP, never to dropping the gate.
- **D-7 — App-drawn one-row title bar with our own window buttons (Linux/Win).**
  Operator decision. Reverses at: operator.
- **D-8 — Focus mode with settle-on-Ctrl-release / 400 ms idle.** Operator
  decision (with explicit "don't bounce during rapid Ctrl+Tab"). Reverses at:
  operator.
- **D-9 — Config editor list + detail.** Operator decision. Reverses at:
  operator.
- **D-10 — Ctrl+Tab order is positional, not most-recently-used.** Rationale:
  predictable with groups; browser convention. Reverses at: operator objection.
- **D-11 — Restart = Ctrl+Alt+R → `app.relaunch()` + quit.** Rationale: dev loop
  request; Ctrl+Alt+R is unused by terminals in practice. Reverses at: operator.

- **D-12 — Module/style URLs carry the token in the path** (`/m/<token>/…`),
  so relative ES-module imports inherit it; same constant-time token check,
  realpath-contained in `public/`, `.js`/`.css` only. Rationale: every request
  already needs the token; a query string does not survive relative imports.
  Reverses at: never.
- **D-13 — E2E runs on a private Xvfb when available** (no windows flash on the
  operator's desktop during gate runs), else the existing display, else the
  gate fails with the install hint. Electron's `userData` is redirected to a
  temp dir (`COCKPIT_USER_DATA`) so tests never read or clobber the operator's
  saved layout. Reverses at: never.

- **D-14 — Two dispatch paths, one registry.** `scope:"main"` shortcuts are
  handled in the Electron main process (`before-input-event`); `scope:"app"`
  shortcuts by the in-page dispatcher. Menu items show accelerators but set
  `registerAccelerator: false` on every platform so exactly one path fires.
  macOS is unverified (no Mac in the loop) and is listed as a known gap.
  Rationale: "Ctrl+Q always quits" must survive a wedged renderer. Reverses at:
  never.
- **D-15 — Ratchets are enforced against the merge base.** Size-budget and axe
  allowlist files may only lose entries or lower counts relative to
  `git merge-base HEAD origin/main`; a ratchet file absent at the base may be
  created (bootstrap). Base unavailable → the gate fails closed. CI checks out
  with enough history (`fetch-depth: 0`). Reverses at: never.
- **D-16 — The gate runs e2e in CI too.** `.github/workflows/ci.yml` stops
  skipping the Electron download, installs Xvfb + icewm, relaxes
  `kernel.apparmor_restrict_unprivileged_userns`, and raises the timeout;
  README's "Not covered by the gate: the Electron shell" is rewritten. The e2e
  harness runs Xvfb with a minimal window manager (icewm, else openbox) so
  maximize/restore and focus behave like a desktop; no WM → fail with an
  install hint. Reverses at: if Actions minutes stay unavailable, CI is moot;
  `ci-local.sh` remains the gate either way.
- **D-17 — Layering is gated.** `lib/` imports only `lib/`; `core/` imports only
  `lib/`/`core/`; nothing in `lib/`/`core/` imports `features/`; only `app.js`
  is imported by `index.html`. Checked by a script in the gate. Reverses at:
  never.

### Rejected approaches

- **Bundler / framework migration (Vite, React, Lit)** — new toolchain, new deps
  under the two-week rule, and a rewrite; modules + gates get the enforcement
  without it.
- **Pixel-diff screenshot gating** — flaky across fonts/GPUs; screenshots are
  review artifacts, behaviour and axe are the gates.
- **Stylelint / ESLint plugins for token enforcement** — more dependencies for
  checks a 100-line script does exactly.
- **Electron `before-input-event` as the only shortcut path** — doesn't cover
  the phone/LAN browser UI. Instead (D-14): main-scope shortcuts (quit, restart,
  zoom, devtools, reload) are matched in the main process's `before-input-event`
  from the same registry, so they work even when the page is wedged; app-scope
  shortcuts (tabs, splits, dialogs) go through the in-page dispatcher.
- **`--no-sandbox` for Electron in tests/CI** — disables a security boundary to
  get past a runner restriction; CI relaxes the runner's AppArmor userns sysctl
  instead.
- **Report-only ratchet files** — a JSON count anyone can edit is not a ratchet;
  the gate compares ratchet files against the merge base (D-15).
- **OS-native frame / tidied single-page config editor / text-file config** —
  operator chose otherwise.
- **MRU Ctrl+Tab** — see D-10.

### Evidence

- `server.mjs:97-103` — static route is an explicit allowlist; new modules need
  a contained route.
- `public/app.js:622-628` — xterm custom key handler only special-cases
  Ctrl+Shift+C; every other key is consumed by the terminal (root cause of #5).
- `public/index.html:145` (pre-Task-1 numbering) — `.pane.focused` adds an
  inset box-shadow; plan review found a 1px inset over a padded `.phost` cannot
  by itself hide a row, so the **root cause of #3 is unconfirmed** — Task 8
  diagnoses it (candidates: the global `:focus-visible` outline with negative
  offset on a focused element over the terminal, xterm fit/row rounding, the
  pane border) before fixing.
- `public/index.html:109` (pre-Task-1 numbering) — `#tabs` is `overflow-x: auto`
  with the default scrollbar (root cause of #1).
- Runtime layout nodes are `{type:"leaf", pane}` / `{type:"split", dir, ratio,
  a, b}`; the serialized spec uses short keys (`t/k/id/d/r`) — `app.js:381`,
  `:877`.
- `public/app.js:1676-1760` — tab groups only fold on manual click.
- `main.mjs` (commit 637ebe3) — `titleBarOverlay` draws Electron's generic
  window buttons (root cause of #4).
- `desktop-menu.mjs` — current accelerators; Ctrl+PageUp/Down already exist.
- Env knobs for hermetic tests exist: `COCKPIT_CONFIG`,
  `COCKPIT_SERVER_CONFIG`, `COCKPIT_TMUX_SOCKET`, `COCKPIT_DESKTOP_PORT`.
- `pnpm-workspace.yaml` — `minimumReleaseAge: 20160` (two-week rule applies to
  any new dependency).

### Do not re-adjudicate

- **Cut from scope:** HTML/Markdown preview pane (#14) — first feature for the
  next session, to prove the harness. Phone layout (#15), message box (#17).
- **Deferred:** strict typing of `public/` (#4) — the module split makes it
  tractable; not this wave.
- **Exit choice:** Exit 3 because the operator wants it executed now, with
  subagents, in this session.

### Orchestrator brief

- **Drives:** the plan in `docs/superpowers/plans/2026-11-08-agentic-harness.md`
  via subagent-senior-dev.
- **Gates:** none inside the loop. Back gate: PR finalize via `/prep-pr`; the
  repo has no branch protection and `auto_merge: false`, so the PR is left open
  for the operator to merge.
- **Terminal state:** one open PR from `feat/agentic-harness`, gate green,
  screenshots reviewed, plus the operator's end-of-session prompts.
