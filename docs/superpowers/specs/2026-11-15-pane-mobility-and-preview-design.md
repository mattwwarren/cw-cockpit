# Pane mobility and the markdown/HTML preview pane

Status: design approved in dialogue 2026-11-15; spec for two swings (F1, then F2).
Exit: 2 (long-term execution). See the Handoff Brief at the end.

## Why

README.md lists "Markdown / HTML preview pane" under "Not done yet". Agents
(Claude, Codex, OpenCode) print file paths constantly (plans, RFCs, review
docs), and there is no way to read them next to the session that wrote them.
The operator also wants to rearrange live sessions: pull a split out into its
own tab, put it back as a split, swap two panes, reorder tabs. Today only
dividers drag; nothing moves a pane or reorders a tab.

The two ideas share one mechanism (a pane that can move between tabs and
splits), so they ship as two deliverables in order:

- **F1 pane mobility**: move, swap and reorder, for every pane kind.
- **F2 preview**: a new `preview` pane kind, a server render pipeline, and path
  hotlinks in terminal output. It rides on F1.

## F1: pane mobility

### Operations (pure logic, `public/lib/layout.js`)

The layout tree is `{type:"leaf", pane} | {type:"split", dir, ratio, a, b}`.
Add pure operations, unit-tested in node, with no DOM and no state:

- `removeLeaf(root, pane)`: remove a leaf and collapse its parent split so the
  sibling takes the parent's place. Returns the new root (or `null` when the
  leaf was the whole tree).
- `insertLeafAt(root, target, pane, edge)`: put a leaf beside `target` on the
  `left | right | top | bottom` edge, creating a split with ratio 0.5.
- `swapLeaves(root, a, b)`: exchange two leaves, keeping the split shape.
- Tab order helper: reorder a tab within its group (pure index maths, like
  `tab-order.js`).

### DOM and state

- Moving a pane re-parents its existing DOM node and calls the existing fit
  path. The pane keeps its xterm and its WebSocket (`state.js:8` says every pane
  owns both). An e2e test must prove terminal output and typed input survive a
  move. This is a design intent that the test verifies; it is not yet verified.
- `splits.js` gains the DOM side of the three operations. `insertSplit`
  (`splits.js:88`) is the only insertion that exists today.
- A tab's workspace group is `leavesOf(tab.root)[0].dir` (`tab-groups.js:58`),
  so moving or swapping the first leaf can change a tab's group. Every move
  ends with `refreshTabGroups()` and `saveLayout()`.
- Moving the last pane out of a tab closes the now-empty tab without disposing
  the moved pane (`closeTab` disposes leaves, so it needs a path that excludes
  the moved one).

### Routes (all required; drag is not the only one)

DESIGN.md requires a visible route for essential actions and keyboard and touch
support. Primary route: a pane-header menu (the header already holds the split
and close buttons, `panes.js` `createPane`) with:

- Move to new tab
- Move to tab ▸ (lists open tabs; lands as a split of that tab's focused pane)
- Swap with ▸ (lists the other panes in this tab)

Extra routes: drag from the pane header (never the body: tmux owns the mouse
inside a terminal, UX-CONVENTIONS.md:42), with drop zones on a pane's edges
(split), a pane's centre (swap), a tab button (move into that tab) and the empty
tab strip (new tab); long-press on touch, via `core/long-press.js`.

Tab reorder works within a group only, because the strip is grouped by
directory and group order is derived (`tab-groups.js`). Drag and keyboard
(menu: Move left / Move right).

### Acceptance scenario (must be an e2e test)

1. A `claude --worktree`-style launcher session S1 is open in tab T1.
2. Split right: T1 = [S1 | V1].
3. V1 → Move to new tab: T1 = [S1], T2 = [V1]. V1's terminal is not restarted.
4. In T2, split and launch a second session S2: T2 = [V1 | S2].
5. Swap V1 and S2: T2 = [S2 | V1]. T1 and T2 are in the same workspace group.
6. Drag S2's header onto T1's tab button: S2 lands as a split of T1; reorder T1
   and T2 with the keyboard route. The layout survives a reload.

### Conventions to add (UX-CONVENTIONS.md, each with an e2e test)

Pane header menu actions and their focus return; drag only from the header; a
moved pane keeps focus; reorder within a group; tab-group refresh after a move.

## F2: preview pane

### Opening (hotlinks)

- A custom xterm link provider in `panes.js` (not `WebLinksAddon`, which only
  matches URLs) recognises `.md`, `.markdown`, `.html` and `.htm` paths,
  absolute or relative to `pane.dir`, with an optional trailing `:line` that is
  ignored. Ctrl-click (Cmd-click on macOS) opens; a plain click stays the
  program's (UX-CONVENTIONS.md:41).
- Detection is pure logic in `public/lib/preview-links.js` with a unit test.
- The click calls one function, `openPreview({ path, dir })`. It adds a
  `preview` pane as a split in the active tab, or focuses an existing pane for
  the same path. A future agent-run `open` command would call the same function
  (deferred, not scheduled; see the brief).

### Pane kind and the seam

- New kind `preview`, saved as `{k:"preview", id:<absolute path>}`. The path is
  the identity (D-7). Restore re-reads the file; a missing file shows "file not
  found" in the pane.
- `layout.js` `cleanSpec` accepts only `KIND_CLAUDE` and `KIND_TMUX` today, and
  `panes.js`, `tabs.js` and `splits.js` sit in the ten-module import cycle
  (ARCHITECTURE.md:249-254). The preview kind therefore registers through a
  small `core/` registration point (a pane-kind registry) so `layout.js` and
  `persistence.js` never import the feature. The `import cycles` gate must not
  grow. This is a named structural call.
- Files: `lib/preview-links.js`, `core/pane-kinds.js`, `features/preview.js`,
  `styles/preview.css` (tokens only), each under 400 lines.

### Server (root `*.mjs`, `tsc --strict`)

- `GET /api/preview?path=` behind the existing token. Containment copies
  `launcher.mjs:316-337` (reject `..` and unsafe names, realpath, must sit under
  the configured root), applied to files. Every read re-checks; a stale saved
  layout cannot become a read outside the root.
- Response: `{ html, mtime, size }` or a typed error (`not_found`,
  `outside_root`, `too_large` over about 2 MB, `unsupported`).
- A renderer registry: `render({ path, bytes, dir }) -> { html }`. Output is
  untrusted and is always sanitized. Built-ins: markdown (server-side parser +
  sanitizer, exact versions pinned) and HTML (sanitized). Config-defined command
  renderers (argv, stdin to stdout, like launchers) are a separate later design.

### Display (inert, read-only)

- The pane renders the HTML in `<iframe sandbox>` through `srcdoc`, so the
  iframe's URL carries no token. CSP: `default-src 'none'; style-src
  'unsafe-inline'; img-src data:`. No scripts; relative images and CSS do not
  load in v1.
- Sandbox value (planning call, D-12): `sandbox="allow-same-origin"` and nothing
  else, so the page can keep the scroll position across refreshes (it can read a
  same-origin iframe's scroll, not an opaque one). Safe only because no script can
  run in the document. If scripts ever become an opt-in, drop `allow-same-origin`
  in the same change; an e2e assertion pins today's exact value.
- Styles (planning call): `<style>`, `class`, `id` and `style` attributes are kept
  so agent HTML is readable; the CSP above (no network, no fonts, only `data:`
  images) is what keeps CSS inert. Relative images and stylesheets do not load.
- Why this matters: page URLs carry the token in their path (`/m/<token>/...`,
  `server.mjs:55`), and the PTY WebSocket is not subject to CORS. A script in an
  agent-written HTML file that could read its own location could open a shell.
  The srcdoc + no-script + CSP combination closes that, and an e2e test proves a
  script in a previewed file does not run.
- The preview is read-only: no comments, no message box, no input to agents.
- The page polls mtime and size while the pane is visible (the `polling.js`
  pattern) and reloads on change with scroll position kept. A deleted or
  unreadable file shows a banner, not a blank pane.

### Tests and gates

Unit: link detection; path containment (`..`, symlink escape, outside root);
renderer registry; sanitizer payloads (script, `javascript:` URLs, event
handlers); size and typed errors. E2E (`preview.e2e.mjs`): Ctrl-click opens a
split; file edits refresh; the pane moves between tabs and splits (F1);
`assertAccessible`; screenshots read; a script in a previewed file does not
run. UX-CONVENTIONS.md gains lines for Ctrl-click on a path and the preview
pane, each with its test. `scripts/ci-local.sh` passes.

## Out of scope

- OS-window pop-out of a pane or tab (deferred, not scheduled, not promised). If
  it is ever built it reuses F1's model with a window as another host for a tab,
  and needs `main.mjs`, `ipc.mjs` and the exit guard reworked from one window to
  many, plus a live terminal handover (tmux sizes a session to its smallest
  attached client).
- The agent-run `open` command (needs URL and token discovery in the session
  environment; does not reach cw-launched Claude background sessions).
- Config-defined renderer commands; scripts in previewed HTML; any interaction
  from the preview back to agents (that stays with the CLI and MCP; a messaging
  bus is a possible future idea, not today); a keyboard shortcut for either
  feature (protected-key rules make that its own decision).

## Handoff Brief

**Authored:** 2026-11-15 at f4fe212
**Exit:** 2 long-term execution

### Decisions

- **D-1 — Preview is a pane kind** in the tab/split layout, not a modal or an
  external window. Rationale: it is read beside a live agent. Reverses at: never.
- **D-2 — Pop out means pane to tab and tab to split inside the main window.**
  The free-resizing OS window is deferred, unscheduled and not promised.
  Rationale: the operator's workflow (S1/S2 across T1/T2) is layout movement;
  multi-window IPC is the riskiest piece. Reverses at: a later design, if the
  operator asks for it.
- **D-3 — Hotlinks are path links in terminal output.** The agent-run `open`
  command is deferred and unscheduled; both would call `openPreview`. Rationale:
  path links need no credentials and cover every session type. Reverses at:
  operator request.
- **D-4 — Previewed files are inert.** Sanitized HTML in a script-free sandboxed
  `srcdoc` iframe with a restrictive CSP and no token in its URL. Scripts are a
  later one-attribute opt-in. Rationale: the token-in-URL and WebSocket exploit
  above. Reverses at: a design that re-proves all three invariants.
- **D-5 — The preview is read-only.** No interaction with agents from the UI;
  that stays with CLI and MCP. Reverses at: operator request.
- **D-6 — Rendering is server-side behind a renderer registry.** Markdown and
  HTML are built-ins. Config-defined argv renderers are a later design. Not
  in-process plugins. Rationale: untrusted content stays out of the privileged
  page; argv renderers reuse the launcher trust model. Reverses at: never for
  in-process plugins.
- **D-7 — A preview pane's id is its absolute path** (`{k:"preview", id}`), with
  containment re-checked on every read. Reverses at: plan review if a layout
  migration problem appears.
- **D-8 — Pane mobility is general and ships first (F1).** It covers every pane
  kind; the preview (F2) depends on it. Rationale: it is useful alone.
  Reverses at: never.
- **D-9 — The preview kind registers through a `core/` pane-kind registry** so
  `layout.js` and `persistence.js` do not import the feature and the import
  cycle does not grow. Reverses at: plan review if the registry proves too heavy.
- **D-10 — Drag is never the only route.** The pane-header menu is the primary
  route; drag and long-press are extra. Drag starts on the header only.
  Rationale: DESIGN.md and tmux owning the mouse in the body.
- **D-11 — Tab reorder is within a workspace group only.** Reverses at: a later
  design, if cross-group ordering is wanted.

- **D-12 — Preview iframe sandbox is `allow-same-origin` only** (no
  `allow-scripts`), so scroll survives refresh. Rationale: DESIGN.md asks live
  updates to keep scroll; the document cannot run script (sandbox, CSP meta,
  sanitizer). Reverses at: the design that adds scripts, which must drop
  `allow-same-origin` in the same change.
- **D-13 — A preview pane never decides a tab's workspace group** unless it is
  alone in the tab (`workspaceOf` skips preview panes). Rationale: swapping a
  preview to the left must not move the tab to the file's directory group.
- **D-14 — Previews are root-only and refused on a LAN bind without
  `COCKPIT_ALLOW_LAN_LAUNCH=1`.** Rationale: a preview is a file read of the
  workspace, the same exposure class as terminals and config. Known limit: files
  outside the workspace root (for example plans under `~/.claude`) cannot be
  previewed; extra allowed roots are a later config decision.

### Rejected approaches

- **Modal dialog for the preview** — covers the terminal, defeating the use case.
- **System-browser tab or separate window for the preview** — loses cockpit
  consistency and the in-app hotlink; the token would reach browser history.
- **OS-window pop-out in v1** — needs multi-window IPC and live terminal
  handover before the layout model is settled.
- **Copy semantics for pop-out (window as an extra view)** — duplicates state;
  not what the operator described.
- **Client-side markdown (vendored `marked` + DOMPurify)** — a sanitizer bug
  would land in the privileged page.
- **Hand-rolled minimal markdown renderer** — misses tables, task lists and
  nested fences; a maintenance trap.
- **In-process JS plugins** — a plugin crash or hang takes down the server that
  brokers every terminal; full server privilege; no module-loading story.
- **Scripts allowed in the sandbox in v1** — safe only if three independent
  invariants all hold; ship inert first.
- **Server-issued preview ids** — ids die on server restart and add a failure
  mode on restore.
- **One big swing for F1 + F2; preview first, mobility later** — mobility is
  useful alone and the preview depends on it.
- **Building a `sprint_buildout` segment instead of Exit 2** — needs an RFC
  series, a config block and a Notion mirror; F1 and F2 are two flat swings.

### Evidence

- `README.md:366` — "Markdown / HTML preview pane" is listed under "Not done yet".
- `public/features/panes.js:178` — `WebLinksAddon` matches URLs only; Ctrl-click
  uses `window.open`.
- `public/features/panes.js:202` — a pane's `dir` comes from `dirOf(kind, id)`.
- `launcher.mjs:316-337` — realpath containment under the configured root; the
  pattern the preview route copies for files.
- `launcher.mjs:493-494` — launcher passes only `COLORTERM` and the launcher's
  own `env` into a session; no cockpit URL or token reaches sessions.
- `static-modules.mjs:25-29,63-65` — `/vendor/*` routes are a closed list;
  `public/` serves `.js`, `.css` and `.woff2` only, realpath-contained.
- `server.mjs:55` — the token is random per run; page assets are served at
  `/m/<token>/...`.
- `public/lib/layout.js` (`paneKey`, `serializeNode`, `cleanSpec`) — saved
  layouts are `{t:"p", k, id, label}` and `cleanSpec` accepts only the `claude`
  and `tmux` kinds.
- `public/features/splits.js:32` — only dividers drag today; `:88`
  `insertSplit` is the only leaf insertion.
- `public/features/tabs.js` (`createTab`, `closeTab`) — `closeTab` disposes every
  leaf; there is no tab reorder.
- `public/features/tab-groups.js:58` — `workspaceOf(tab)` is the first leaf's dir.
- `public/core/state.js:8` — every pane owns its own xterm and WebSocket.
- `main.mjs:104-111` — one `BrowserWindow`; only `http(s)` leaves the window.
- `ipc.mjs:43-46` — `onFromPage` accepts only the one window's `webContents`.
- `ARCHITECTURE.md:249-254` — ten feature modules form one import cycle that
  must not grow; the fix is a `core/` registration seam, not a drive-by.
- `UX-CONVENTIONS.md:41-42` — Ctrl-click on a URL opens the browser; the mouse
  never manages the hidden tmux.
- `.claude/project-config.yaml` — tracking is `github-issues`, no
  `sprint_buildout:` block; `docs/rfcs/` does not exist.

### Do not re-adjudicate

- **Cut from scope:** the OS-window pop-out, the agent-run `open` command,
  config-defined renderers, scripts in previewed HTML, interaction from the
  preview to agents, keyboard shortcuts for either feature, cross-group tab
  reorder.
- **Deferred:** config-defined renderer commands and the OS-window pop-out →
  each its own design, when the operator asks. The agent-run `open` command is
  not scheduled and no ticket is filed unless the operator asks.
- **Exit choice:** Exit 2 because Exit 1 is unavailable (no `sprint_buildout:`
  block, no RFC series) and the work is two flat swings.
- **Swing expectation:** both F1 and F2 are swings (one parent ticket each with
  the phases inlined, shipped as one PR). Phases are one system each.

### Orchestrator brief

- **Drives:** `writing-plans` for a plan covering F1 then F2, then
  `/graduate-plan` filing two swing tickets on GitHub issues (F1 first; F2
  depends on F1), then `/auto-dev` per ticket through `ui-change`.
- **Gates:** the operator reviews and merges PRs by hand (`auto_merge: false` in
  `.claude/project-config.yaml`). Every `public/` change goes through the
  `ui-change` skill and the `ux-reviewer` agent. F2 also needs the structural
  seam (D-9) before the pane kind. A plan or ticket that would add a script
  capability to previewed HTML, widen the containment rule, or grow the import
  cycle stops for the operator.
- **Terminal state:** `scripts/ci-local.sh` prints `GATE PASSED` on each branch;
  F1's acceptance scenario and F2's no-script test pass as e2e; screenshots
  read; UX-CONVENTIONS.md updated alongside each feature's tests.
