# RFC 0002 test audit

- **Ticket:** #118 (RFC 0002, X1)
- **Audited commit:** `0135ae99a91ae368a5ecf0369896d31dd55a6b8e`
- **Status:** awaiting operator review (blocks X4, #121)
- **Scope:** 167 test files, 151 distinct axe scan variants at 128 call sites. This document changes no test; X4 carries out the reviewed verdicts.
- **Method:** every file was read in full and classified per title. The audit is a reading of the source: no test was run for it.

**Totals by verdict**

- keep: 163 (102 unit, 61 e2e)
- split: 4 (1 unit, 3 e2e)
- demote: 0 (0 unit, 0 e2e)
- delete: 0 (0 unit, 0 e2e)

**Duplicate axe scans:** 3 groups, 4 scans that may be collapsed.

## Points for the operator's review

_To be filled._

## Rubric

**Ours:** root `*.mjs`, `public/`, `bin/`, `pty_bridge.py`, `tmux.conf`, `scripts/`, and our config and schema files.

**Not ours** (use these names in the `external` field, comma-separated, or `none`): `tmux`, `electron`, `chromium` (including CDP and CSS engine behaviour), `xterm.js`, `cw`, `claude-code`, `art-service`, `node`, `python`, `git`, `npm`, `linux-desktop` (X11, window manager, `.desktop`), `macos`, `fonts`, `library:<name>` (ws, marked, sanitize-html, axe-core, playwright).

**Decide per test title, in this order:**

1. Read the assertions, not just the title and header comment.
2. Decide whether the test **pins a contract of ours**. It does only when it runs or reads a line of ours and the asserted behaviour is something our code implements, configures or handles at a boundary, so that an edit to our code, or a boundary change our code relies on, breaks it. This includes running our code against a real tmux, Electron or Python, and pinning a captured cw or Claude shape. A test with no explicit assertion that runs our code and fails if that code throws also counts. It **pins no contract of ours** when it runs no line of ours, or would pass or fail the same with our behaviour removed: it asserts only the external system's own behaviour or default, or the test harness's, or it asserts nothing (no explicit assertion, and nothing in it can fail on our behaviour or an external one). A line of ours that only restates the external system's default, where the test would still pass with that line removed, does not make a contract. For a test that pins no contract of ours, also decide whether it **asserts external behaviour our code relies on**, meaning that a file of ours would misbehave if that behaviour changed. Running no line of ours does not rule this out.
3. **Duplicate check, before any keep or demote.** Only for a test that pins no contract of ours and, in all of its assertions, asserts no external behaviour our code relies on: does another named test assert the same behaviour with the same or stronger inputs? For a test that asserts nothing, this means another test runs the same steps with the same or stronger inputs. If yes, **delete**, naming the covering file and title. The covering test must not itself be `delete`, so of two such copies exactly one survives and goes on to step 5.
4. A test that pins a contract of ours is **keep**, even when it is duplicated (D-9); it is never `delete`. If another test covers it, name that file and title in the reason.
5. Every other test that pins no contract of ours is **demote**. This includes every test that asserts external behaviour our code relies on, duplicated or not (D-1, the external tier); its reason names the file of ours that relies on it, and any covering test. The one exception is a test that asserts nothing and was not deleted at step 3: **keep** with the reason `unsure: asserts nothing`.
6. If unsure at any step, **keep** and start the reason with `unsure:`.

These rules apply to test titles. Duplicate axe scans are marked under the axe state key below.

**File verdict:** `keep`, `demote` or `delete` when all titles agree. Otherwise `split`. If one title mixes both kinds and the assertions separate cleanly, the file is `split`, the title is marked `divide`, and a note names the assertions going each way. If they do not separate, it is `keep`.

**Never demote for these reasons alone:** slow, flaky, needs a real process, or skipped on some platforms. Note those in the reason.

**Calibration anchors:**

- `test/tmux-conf.test.mjs` is keep (our config against a tmux 3.4 limit).
- `test/e2e/debug-switch.e2e.mjs` is split:
  - Keep "answers on loopback and lists the cockpit window" and "a mounted terminal pane says which renderer it ended on".
  - Demote "does not answer on this machine's other addresses" (the RFC's own example).
  - Demote "performance metrics are readable over the protocol".
- A pure `public/lib` test is keep with external `none`.
- Two tests that pin the same contract of ours are both keep, each reason naming the other.
- A test that asserts only an external system's own behaviour that no line of ours relies on, which another named test already asserts with the same or stronger inputs, is delete.
- A test that runs no line of ours and asserts external behaviour our code relies on is demote, even when another test asserts the same.

**Axe state key:** visible UI and interaction state, theme, viewport and zoom, reduced motion, scope.

- Two scans are **duplicates** only if theme, motion and layout are the same and the rendered element kinds, roles, status classes and focus or hover state are the same.
- **Layout is the same** only for equal sizes, or sizes with no difference in matching media queries and no visible reflow. The `@media` queries are listed below. Zoom is distinct.
- **Scope:** a full-document scan covers a `within` scan of the same state, so the narrower one is the duplicate. The reverse never holds.
- **Labels are not states.** `"config-editor"` is reused for many different states, and different labels can name one state.
- **Fixture text** that changes no rendered kind of element does not make a new state.
- **When unsure,** it is not a duplicate; record it as a near-duplicate.
- **State is cumulative.** Tests in a file share one app, so trace `before`, earlier tests, `emulateMedia` and `setViewportSize` up to each call.
- **One call site may run several times** (orientation, width, edge and scheme loops, and `test/e2e/board-navigation.e2e.mjs:234` with two labels). Write one scan entry per distinct executed variant, repeating the call site.

**`@media` queries in `public/styles` at the audited commit:**

- `responsive.css:1`: `(max-width: 700px), (pointer: coarse)` (stacked layout and the terminal key bar)
- `config-editor-form.css:225`: `(max-width: 719px)` (config editor stacks)
- `board.css:183`: `(max-width: 720px)` (two-column board rows)
- `sidebar.css:138`: `(prefers-reduced-motion: reduce)`
- `tokens.css:91`: `(prefers-color-scheme: dark)`

**How to read the external field.** It names a system a file exercises for real, or whose behaviour or data shape the file pins through a fake or a capture. `node` appears where real file, socket, crypto or process behaviour is exercised, not merely because Node runs the test. Every e2e file runs on Electron and Chromium under Xvfb with a window manager and is driven by Playwright, so `electron` and `chromium` are always listed, `linux-desktop` only where the window manager or X matters, and `library:playwright` only where a verdict depends on its emulation. An e2e terminal also passes through `pty_bridge.py` (Python) and `ws`; those are named only where the assertions reach them.

## File verdicts

### Unit

- `test/appearance.test.mjs` — verdict: keep — external: node — reason: pins appearance.mjs, public/lib/appearance.js, config-editor.mjs validation, config-doc and terminals-api.mjs serving only clean values (tmux is a fake); overlaps test/config-schema.test.mjs "a setting's server problem lands on its own field"
- `test/board-art-api.integration.test.mjs` — verdict: keep — external: node, cw — reason: pins board-art-api.mjs routing, auth, demand validation, headers, silence and restart persistence through a real server.mjs with a captured-cw stub; slow (spawns servers, waits up to 8 s on the roster with a 5 s cw interval) and needs /bin/sh; overlaps test/board-art-live-cache.test.mjs "fingerprints hash the full UTF-8 tuple and conflicts survive corrupt or missing blobs"
- `test/board-art-book.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/art-book.js bind and release timing across evolution, fold and departure, and its use by public/lib/board/scene.js
- `test/board-art-cache.test.mjs` — verdict: keep — external: node — reason: pins board-art-cache.mjs coalescing, atomic publish, repair, symlink and growth refusal and origin isolation; uses real fs with mocked fs.open and fs.rename, and POSIX symlinks
- `test/board-art-contract.test.mjs` — verdict: keep — external: node — reason: pins board-art-contract.mjs revision digest (RFC 0001 D-8), manifest, sidecar and index validation and board-art-png.mjs validatePng
- `test/board-art-demand.test.mjs` — verdict: keep — external: none — reason: pins public/features/board-art-demand.js lease renewal, backoff, retirement and eligibleArtRows roster gating
- `test/board-art-identity.test.mjs` — verdict: keep — external: node — reason: pins public/lib/board/art-identity.js alias, family modulo and idle digest against node:crypto as an independent oracle
- `test/board-art-live-cache.test.mjs` — verdict: keep — external: node, cw — reason: pins board-art-live-cache.mjs conflict, publish, pruning and race safety and board-art-cache.mjs profile cancellation; one test drives cw_feed.mjs with captured cw output; overlaps test/board-art-api.integration.test.mjs "a seeded alias conflict survives roster departure, return and restart"
- `test/board-art-live.test.mjs` — verdict: keep — external: cw — reason: pins board-art-live.mjs identity vectors, lease, backoff, terminal and collision rules, including against the real cw_feed.mjs on captured cw output
- `test/board-art-transport.test.mjs` — verdict: keep — external: node — reason: pins board-art-transport.mjs origin parsing, request options, MIME and status handling, shared four-slot limit, timeouts and redirect refusal; one 25 ms wall-clock timeout
- `test/board-browser-art.test.mjs` — verdict: keep — external: none — reason: pins public/features/board-art.js and board-bitmap-cache.js demand, decode concurrency, shared allowance and handle closing against a test double
- `test/board-browser-live-art.test.mjs` — verdict: keep — external: none — reason: pins public/features/board-art.js live-family staging, retry, budget and hide or reopen behaviour; relies on short 30 ms real-time sleeps
- `test/board-cw-payload.test.mjs` — verdict: keep — external: none — reason: pins cw_feed.mjs getRail vs get (rail omits board, one shared refresh, full terminalEvidence retained, recovery); all four cw sources are overridden with inline data
- `test/board-evolution-diff.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/diff.js and evolution.js condition precedence, tiers, wear, composite keys and event shapes; overlaps test/board-snapshot-step.test.mjs "A2 JSON tuple keys distinguish the exact client-first delimiter collision"
- `test/board-idle.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/idle.js form collapse, identity bytes, gait profile table, prototype-key rejection and offsets
- `test/board-input.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/input.js poll settlement and validation with core/state.js defaults, list.js and snapshot.js adaptation, and cw-projection.mjs buildView board mode
- `test/board-layout.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/layout.js band constants, roster hit gaps, overflow capacity, hit testing and placement order
- `test/board-list.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/list.js retention, departure, gate and status-text rules, plus one path through cw_feed.mjs and step.js
- `test/board-moments-replay.test.mjs` — verdict: keep — external: node — reason: pins public/lib/board/step.js HATCH, UNFOLD, FOLD and interaction continuity, and replay determinism through test/replay/board-moments.mjs (first title spawns three node processes)
- `test/board-moments.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/step.js pose timelines (EVOLVE, DEVOLVE, FOLD, pulses, crowns, shift) with layout.js and identity.js
- `test/board-navigation.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/navigation.js agent matching, split threshold, role-target gating and staleness, and public/lib/claude-agent.js identity lookup
- `test/board-scene.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/scene.js and scene-geometry.js paint order, pick priority, fitted bounds and scheduling over step.js frames; two crowded-layout titles sweep many samples and are likely the slower ones (not measured)
- `test/board-schedule.test.mjs` — verdict: keep — external: none — reason: pins public/features/board-schedule.js frame cap, hidden cancellation, stale-callback discard and deadline wake using a fake timer
- `test/board-snapshot-step.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/snapshot.js adaptation and step.js baseline, ordinal, expiry, immutability and target-clearing rules, partly through cw_feed.mjs; overlaps test/board-evolution-diff.test.mjs "direct A2 delimiter-collision identities retain separate terminal outcomes"
- `test/board-waiting-legend.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/waiting.js ledger and thresholds and legend.js 90 second roll, plus one step.js sampling case
- `test/check-ratchets.test.mjs` — verdict: keep — external: git, node — reason: runs scripts/check-ratchets.mjs and lib/axe-allowlist.mjs in throwaway repos (allowlist shrink-only, exit 2 without merge base); test/ratchet.test.mjs "size check: no origin/main means exit 2, never a pass" and "an added key fails" pin the shared git-files and ratchet libs
- `test/claude-agents.test.mjs` — verdict: keep — external: cw, claude-code — reason: claude-agents.mjs identity validation for feed bindings (via cw_feed.mjs), agents-reader cache, inflight sharing, error recovery and connect-time identity guard
- `test/claude-sessions.test.mjs` — verdict: keep — external: claude-code — reason: claude-sessions.mjs mapping, filtering, staleness window and trusted flag over captured session files; the unreadable-directory assertion is skipped when run as root
- `test/cli-launcher.test.mjs` — verdict: keep — external: node, linux-desktop, macos — reason: bin/cw-cockpit.mjs launcher-flag wiring, exit codes and no login shell; .desktop tests are Linux-only (one also needs a shell-safe checkout path) and the three login-shell tests run only on macOS; overlaps test/launcher-install-linux.test.mjs "uninstall: removes the Linux .desktop entry it wrote, then reports nothing to do", test/launcher-install-linux.test.mjs "Linux: a .desktop file it did not write is never overwritten or deleted"
- `test/command-availability.test.mjs` — verdict: keep — external: none — reason: launcher.mjs commandAvailable resolves relative programs against the project directory
- `test/command-line.test.mjs` — verdict: keep — external: none — reason: public/lib/command-line.js parse and format of argv, including error messages
- `test/config-doc.test.mjs` — verdict: keep — external: none — reason: pure public/lib contracts of config-doc.js, command-line.js (shellQuote, formatCommand) and config-problems.js
- `test/config-editor-state.test.mjs` — verdict: keep — external: none — reason: pins dirty, saved, draft and epoch state of public/features/config-editor/state.js and removeItem in config-doc.js
- `test/config-editor.test.mjs` — verdict: keep — external: node — reason: pins config-editor.mjs validation, atomic 0600 save, backups and symlink safety on a real filesystem (POSIX modes and symlinks)
- `test/config-hints.test.mjs` — verdict: keep — external: none — reason: pins public/lib/config-hints.js reading descriptions from our two schema files, with fallbacks
- `test/config-schema.test.mjs` — verdict: keep — external: node — reason: every-setting-in-the-editor gate over our schemas, config-schema.js, env-overrides.mjs, runtime-settings.mjs, cw-feed-config.mjs and server source env names; overlaps test/appearance.test.mjs "appearance problems land on their own fields, with their message"
- `test/contrast.test.mjs` — verdict: keep — external: none — reason: reads public/styles/tokens.css and pins WCAG contrast of our token pairs plus both dark-theme switch blocks
- `test/cw-projection.test.mjs` — verdict: keep — external: cw — reason: pins cw-projection.mjs parse, attention and view rules and cw-board.mjs projection against captured cw output; the COCKPIT_LIVE live title is skipped by the gate
- `test/cw-session-links.test.mjs` — verdict: keep — external: node — reason: pins cw-session-links.mjs resolution, cw-board.mjs bindings and the server.mjs waited read; one title spawns a real server with a sh cw stub and sleeps over 5 s
- `test/cw_feed.test.mjs` — verdict: keep — external: cw — reason: pins cw_feed.mjs caching, degradation, validation and pair publication against captured cw output, plus board-art-live.mjs backoff and mint checks
- `test/design-tokens.test.mjs` — verdict: keep — external: none — reason: pins the pass and fail cases of scripts/lib/design-tokens.mjs, including the css-scan and js-scan behaviour it uses
- `test/desktop-menu.test.mjs` — verdict: keep — external: electron — reason: pins the desktop-menu.mjs template built from public/lib/shortcuts.js (accelerators shown but not registered, menu set, click ids)
- `test/desktop-power.test.mjs` — verdict: keep — external: electron — reason: pins desktop-power.mjs single blocker, boolean-only input and release on navigation, crash or close, with Electron faked
- `test/desktop-theme.test.mjs` — verdict: keep — external: electron, linux-desktop, node — reason: pins desktop-theme.mjs themeSource choice, fixed gsettings argv, stale-read guard, ipc filtering and the shell-free execRunner against a real node child
- `test/electron-repair.test.mjs` — verdict: keep — external: node, python, npm — reason: pins electron-repair.mjs policy and its wiring in bin/cw-cockpit.mjs through a real pty and the real npm config; needs python3 with no skip guard; test/preflight.test.mjs "cli: a missing Electron binary fails --check fast with a fix and no download attempt" overlaps
- `test/exit-guard.test.mjs` — verdict: keep — external: electron — reason: pins exit-guard.mjs request and reply protocol, timeouts, force-exit and final versus reload actions, with fake ipcMain and mocked timers
- `test/font-stack.test.mjs` — verdict: keep — external: none — reason: static gate that public/ names the monospace stack only through --font-mono in tokens.css; overlaps test/e2e/font.e2e.mjs "--font-mono puts the bundled face first and keeps the old stack as the fallback"
- `test/gate-scripts.test.mjs` — verdict: keep — external: git — reason: runs scripts/check-no-suppressions.sh (fails closed) and scripts/ci-local.sh (tool preflight, fail-fast step naming) with stub tools; needs bash
- `test/import-cycles.test.mjs` — verdict: keep — external: none — reason: pins scripts/lib/import-cycles.mjs graph, cycle detection and ratchet messages
- `test/input-buffer.test.mjs` — verdict: keep — external: none — reason: pins ordering, limit and overflow latch of public/lib/input-buffer.js
- `test/ipc.test.mjs` — verdict: keep — external: electron — reason: pins ipc.mjs origin, web-URL and sender filtering; test/window-controls.test.mjs and test/desktop-theme.test.mjs re-check the same filtering through their registrations; overlaps test/window-controls.test.mjs "a message from any other sender is ignored"
- `test/keep-awake-page.test.mjs` — verdict: keep — external: none — reason: pins what public/features/keep-awake.js sends to the desktop bridge and when; overlaps test/keep-awake.test.mjs "while-working does not hold on a poll that failed; an unknown mode is off"
- `test/keep-awake.test.mjs` — verdict: keep — external: none — reason: pins public/lib/keep-awake.js hold rule and that config.schema.json offers the same modes and default; overlaps test/keep-awake-page.test.mjs "a failed agents poll holds nothing under while-working"
- `test/launcher-install-linux.test.mjs` — verdict: keep — external: linux-desktop — reason: launcher-install.mjs Linux entry content, ownership marker, injection allowlist and uninstall; overlaps test/cli-launcher.test.mjs "--uninstall-launcher removes the launcher --install-launcher wrote", test/cli-launcher.test.mjs "--uninstall-launcher refuses a .desktop file it did not write, with exit 1"
- `test/launcher-install.test.mjs` — verdict: keep — external: macos, electron — reason: launcher-install.mjs macOS build, staging and swap recovery, ownership refusals, plist keys checked against a captured Electron Info.plist; plutil and codesign are faked so it runs on Linux
- `test/launcher-stub.test.mjs` — verdict: keep — external: node, electron — reason: launcher-install.mjs launchScript stub run for real and launcher-boot.mjs launcherProblem and installedElectronVersion; the latter needs the electron package installed
- `test/launcher-templates.test.mjs` — verdict: keep — external: tmux — reason: launcher.mjs, launcher-terminal.mjs and launcher-summaries.mjs template substitution, refusal, placeholder warnings and LC_CTYPE precedence over a fake tmux runner; overlaps test/template-values.test.mjs "values replace placeholders inside existing argv entries without shell parsing"
- `test/launcher-terminal.integration.test.mjs` — verdict: keep — external: tmux, node — reason: launcher-terminal.mjs wrapper returns to a usable login shell after exit and Ctrl+C on real tmux; no skip guard, so it needs tmux
- `test/launcher.integration.test.mjs` — verdict: keep — external: tmux, node, python, library:ws — reason: server.mjs guards, launch, attach, restart persistence, server and config-editor APIs over real tmux; all tests skipped without tmux; overlaps test/launcher.test.mjs "a single-element command stays one argv value inside the fixed terminal wrapper"
- `test/launcher.test.mjs` — verdict: keep — external: tmux, node — reason: launcher.mjs config normalisation, tree listing and path containment, tmux argv, list parsing, kill validation and CONFIG_KEYS parity; overlaps test/launcher.integration.test.mjs "a one-element program path with spaces remains a single argv value"
- `test/layering.test.mjs` — verdict: keep — external: none — reason: pins scripts/lib/layering.mjs layer rules and fail-closed import scanning
- `test/layout.test.mjs` — verdict: keep — external: none — reason: pins pane tree, persisted spec, drop zone and split ratio logic of public/lib/layout.js
- `test/list-keys.test.mjs` — verdict: keep — external: none — reason: pins navigateKey in public/lib/list-keys.js
- `test/main-actions.test.mjs` — verdict: keep — external: none — reason: pins main-actions.mjs run() main-scope allowlist and exit-guard deferral for reload, quit and restart
- `test/move-menu.test.mjs` — verdict: keep — external: none — reason: pins paneMenuModel and tabMenuModel in public/lib/move-menu.js
- `test/notes.test.mjs` — verdict: keep — external: node — reason: pins notes.mjs, notes-api.mjs and public/lib/notes.js (name allowlist, conflict on changed file, symlink refusal, LAN and origin guards)
- `test/osc52.test.mjs` — verdict: keep — external: none — reason: pins clipboardWrite in public/lib/osc52.js, including never answering a clipboard read
- `test/package.test.mjs` — verdict: keep — external: npm, node, python, electron, xterm.js, library:ws, library:marked, library:sanitize-html — reason: pins package.json files, bin and engines, pty_bridge.py 3.9 syntax and server.mjs serving from a hoisted install; real npm pack and server boot; the python test skips below python3 3.8; overlaps test/preflight.test.mjs "pty_bridge.py stays importable on Python 3.9 (macOS system python): annotations must be lazy"
- `test/pane-kinds.test.mjs` — verdict: keep — external: none — reason: pins register and lookup in public/core/pane-kinds.js
- `test/ports.test.mjs` — verdict: keep — external: node — reason: ports.mjs preferred-port choice and fallback over real loopback sockets, plus env port parsing
- `test/preflight.test.mjs` — verdict: split — external: node, electron, npm, tmux, python, claude-code — reason: preflight.mjs version and Electron checks and bin/cw-cockpit.mjs --check, --help and --version; one title asserts only the electron package manifest; overlaps test/electron-repair.test.mjs "cli: --check on the same machine reports the missing binary and never runs the installer", test/package.test.mjs "package: pty_bridge.py parses as Python 3.9 syntax (macOS's system python3)"
- `test/preview-api.test.mjs` — verdict: keep — external: node, library:marked, library:sanitize-html — reason: pins the /api/preview status, body and refusal contract of preview-api.mjs; overlaps test/preview.test.mjs "a relative path is bad_path (400)", test/preview.test.mjs "an unsupported extension on the request path is unsupported (415)", test/preview.test.mjs "a missing file is not_found (404)", test/preview.test.mjs "a file over the cap is too_large (413) and is not rendered", test/preview.test.mjs "the same etag returns unchanged without rendering; a changed file changes the etag"
- `test/preview-links.test.mjs` — verdict: keep — external: none — reason: pins link detection and path resolution in public/lib/preview-links.js (one case has a 1000 ms time bound)
- `test/preview-problems.test.mjs` — verdict: keep — external: none — reason: pins the per-code and fallback text of public/lib/preview-problems.js
- `test/preview-render.test.mjs` — verdict: keep — external: library:sanitize-html, library:marked — reason: pins the sanitizer configuration, CSP-first document and renderer registry of preview-render.mjs
- `test/preview.test.mjs` — verdict: keep — external: node, library:marked, library:sanitize-html — reason: pins workspace containment, size cap, etag and typed refusals of preview.mjs against real symlinks; overlaps test/preview-api.test.mjs "a relative path is bad_path (400)", test/preview-api.test.mjs "an unsupported extension is unsupported (415)", test/preview-api.test.mjs "a missing file is not_found (404) and the body carries the code", test/preview-api.test.mjs "a file over the cap is too_large (413)", test/preview-api.test.mjs "a matching etag answers 200 with {unchanged: true, etag} and no html"
- `test/pty-bridge.test.mjs` — verdict: keep — external: python, tmux, claude-code — reason: pty_bridge.py env scrubbing per mode and hang-up on stdin EOF, with stub tmux and claude programs; needs python3
- `test/pty-input-classify.test.mjs` — verdict: keep — external: none — reason: pty-input.mjs classifyInput separates keys from mouse, focus and terminal replies
- `test/pty-input.test.mjs` — verdict: keep — external: tmux — reason: pty-input.mjs copy-mode cancel gate ordering, retry, timeout, dispose and tmuxCancelScroll argv and outcomes with fakes
- `test/ratchet.test.mjs` — verdict: keep — external: git, node — reason: pins scripts/lib/ratchet.mjs and scripts/check-size-budget.mjs end to end; test/check-ratchets.test.mjs "ratchets: recording a new violation fails" covers the same shared libs through the other script
- `test/records-config.test.mjs` — verdict: keep — external: none — reason: records-config.mjs keeps records and Claude files to the default tmux socket unless paths are explicit
- `test/resume-plan.test.mjs` — verdict: keep — external: none — reason: resume-plan.mjs resume argv rewriting, contained directory choice and launcher refusals
- `test/resume.test.mjs` — verdict: keep — external: none — reason: public/lib/resume.js ended-pane wording, entry cleaning and comparison
- `test/server-config.test.mjs` — verdict: keep — external: none — reason: server-config.mjs schema parity, validation, fail-closed loading and save through config-editor.mjs
- `test/server-relaunch.test.mjs` — verdict: keep — external: tmux — reason: launcher.mjs relaunchServer (server-relaunch.mjs) refusals and exact respawn-pane argv over a fake runner
- `test/servers-api.test.mjs` — verdict: keep — external: tmux — reason: servers-api.mjs running-server detection, single-flight launch and relaunch, and request guards over a stub tmux
- `test/session-records.test.mjs` — verdict: keep — external: node — reason: session-records.mjs persistence, grace periods, expiry, corrupt-file handling and lock rules on a real filesystem
- `test/sessions.test.mjs` — verdict: keep — external: none — reason: public/lib/sessions.js lampLabel wording
- `test/shared-names.test.mjs` — verdict: keep — external: none — reason: pins the shared constants in public/lib kinds.js, events.js and identifiers.js against our two schemas
- `test/shell-env.test.mjs` — verdict: keep — external: node — reason: shell-env.mjs login PATH read through a real /bin/sh, timeout, merge and UTF-8 locale rules
- `test/shortcuts.test.mjs` — verdict: keep — external: electron — reason: pins the public/lib/shortcuts.js registry, protected terminal keys, matching and the Electron before-input-event adapter
- `test/size-budget.test.mjs` — verdict: keep — external: none — reason: pins scripts/lib/size-budget.mjs limit and shrink-only ratchet messages
- `test/static-modules.test.mjs` — verdict: keep — external: node — reason: boots server.mjs from a temp copy to pin static-modules.mjs token, Host, MIME, header and containment rules and the public/index.html stylesheet links
- `test/tab-close-flow.test.mjs` — verdict: keep — external: none — reason: pins closeTabFlow in public/lib/tab-close.js, including races while a check or question is open
- `test/tab-order.test.mjs` — verdict: keep — external: none — reason: pins the index arithmetic of public/lib/tab-order.js
- `test/tab-session-lib.test.mjs` — verdict: keep — external: none — reason: pins tab-name.js, terminal-keys.js and the closeTargets, closeWarning and endFailure helpers of tab-close.js
- `test/template-values.test.mjs` — verdict: keep — external: none — reason: pins placeholder parsing and shell-free substitution in public/lib/template-values.js (also reached through launcher-templates.test.mjs); overlaps test/launcher-templates.test.mjs "tmux.launch substitutes dynamic values as argv text and refuses missing values"
- `test/terminal-activity.test.mjs` — verdict: keep — external: node — reason: terminal-activity.mjs process parsing and busy rules and the terminals-api.mjs activity route; one test reads the real ps table (ps has no rubric name); overlaps test/terminals-resume.integration.test.mjs "the activity route reads a real terminal: idle, then running, behind the same guards"
- `test/terminals-api.test.mjs` — verdict: keep — external: tmux, claude-code — reason: terminals-api.mjs record, resume, kill, attach-end verdict, guards and log-once with a stub tmux and the captured session file; overlaps test/terminals-resume.integration.test.mjs "launch records at once; a dead tmux server leaves it resumable; resume keeps the name; kill forgets", test/terminals-resume.integration.test.mjs "without shell access (a LAN bind) the route refuses and the list is empty"
- `test/terminals-resume.integration.test.mjs` — verdict: keep — external: tmux, node, python, library:ws — reason: server.mjs record, resume, kill, dead-server detection and activity route over real tmux; all tests skipped without tmux; overlaps test/terminals-api.test.mjs "killing a terminal forgets it; a failed kill keeps the record", test/terminals-api.test.mjs "without shell access the list is empty, tmux is not asked, and nothing is recorded", test/terminal-activity.test.mjs "the activity route names what runs in each asked-for terminal"
- `test/tmux-conf.test.mjs` — verdict: keep — external: tmux — reason: our tmux.conf gives logical operators exactly two operands, the limit in tmux 3.4 (calibration anchor); one title tests only the file's own operand counter
- `test/values.test.mjs` — verdict: keep — external: none — reason: pins plural, pluralNoun and isObject in public/lib/values.js
- `test/window-controls.test.mjs` — verdict: keep — external: electron — reason: pins window-controls.mjs action allowlist, sender and origin filtering (also test/ipc.test.mjs) and window-state push; overlaps test/ipc.test.mjs "onFromPage drops a message from another sender", test/ipc.test.mjs "onFromPage drops a message from a frame on another origin, or with no frame"

### E2E

- `test/e2e/a11y-dark.e2e.mjs` — verdict: split — external: electron, chromium, tmux, xterm.js, library:axe-core — reason: dark run of a11y-kit.mjs: pins our ARIA, contrast, focus rings, 24px targets and axe cleanliness; only the colour-scheme title asserts emulation alone (demote)
- `test/e2e/a11y.e2e.mjs` — verdict: split — external: electron, chromium, tmux, xterm.js, library:axe-core — reason: light run of a11y-kit.mjs: pins our ARIA, contrast, focus rings, 24px targets and axe cleanliness; only the colour-scheme title asserts emulation alone (demote)
- `test/e2e/appearance.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, fonts, library:axe-core — reason: pins our appearance.fontFamily and fontSize apply, live refit, per-field validation and key removal; needs DejaVu Sans Mono and Liberation Mono names to resolve in CSS
- `test/e2e/art-setting.e2e.mjs` — verdict: keep — external: art-service, electron, chromium, library:axe-core — reason: pins General art URL validation, keyboard and touch save, no download until board open on next launch, and launchers untouched
- `test/e2e/board-art-outage.e2e.mjs` — verdict: keep — external: chromium, art-service, tmux, electron — reason: pins that our startup makes no art request or cache and the terminal stays usable while our index route is held and then returns 503
- `test/e2e/board-connection.e2e.mjs` — verdict: keep — external: claude-code, electron, chromium, library:axe-core — reason: pins the pre-attach identity guard, no bridge on abandoned guard, child-exit removal and same-identity keyboard reattach after socket drop
- `test/e2e/board-focus.e2e.mjs` — verdict: keep — external: chromium, electron, tmux — reason: pins our focus ring behaviour (none after mouse, solid after keyboard) on the board title and rows, which relies on chromium :focus-visible heuristics
- `test/e2e/board-list.e2e.mjs` — verdict: keep — external: cw, electron, chromium, library:axe-core — reason: pins stale gate memory, one-time departure announcement, selection and focus preservation, scroll anchoring, invalid publication handling and listener lifetime
- `test/e2e/board-live-art.e2e.mjs` — verdict: keep — external: art-service, chromium, electron, tmux, library:axe-core — reason: pins art lease demand and release and evolution-gated art swap; slow (15s waits) and the LAN test needs a non-loopback IPv4 address
- `test/e2e/board-manual-link.e2e.mjs` — verdict: keep — external: tmux, claude-code, electron, chromium, library:axe-core — reason: pins manual link create, reuse, unlink, disposal and no new socket or launch
- `test/e2e/board-navigation.e2e.mjs` — verdict: keep — external: cw, claude-code, electron, chromium, library:axe-core — reason: pins the verified Open fail-closed rules across both feeds, partly through exercises in board-navigation-kit.mjs
- `test/e2e/board-pane.e2e.mjs` — verdict: keep — external: cw, tmux, electron, chromium, linux-desktop, library:axe-core — reason: pins single board pane, move and swap identity, restore, close focus successors and LAN phone menu; the phone test needs a non-loopback IPv4 address
- `test/e2e/board-parity.e2e.mjs` — verdict: keep — external: art-service, electron, chromium, tmux, linux-desktop, library:axe-core — reason: pins native 1920 and 2560 layout, zoom, split, phone and offline art cache reuse; slow, and an optional COCKPIT_PARITY_PACK changes the pack
- `test/e2e/board-poll.e2e.mjs` — verdict: keep — external: cw, tmux, electron, chromium, library:axe-core — reason: pins board=0 payload selection by pane presence against a real server and rail-only gap retention and late-response rejection
- `test/e2e/board-render-lifecycle.e2e.mjs` — verdict: keep — external: art-service, electron, chromium, linux-desktop, library:axe-core — reason: pins no board work while hidden, minimized, zero-area or closed; has timed sleeps, a style-recalc budget and a synthetic visibility fallback
- `test/e2e/board-render.e2e.mjs` — verdict: keep — external: art-service, chromium, electron, library:axe-core — reason: pins canvas picking, per-form art fallback, painter and scene replay, wear pip visibility and backlog keyboard inspection
- `test/e2e/board-size.e2e.mjs` — verdict: keep — external: chromium, electron, linux-desktop, library:axe-core — reason: pins our canvas sizing CSS, backing store repaint and picking after window resize and at phone width
- `test/e2e/boot.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, library:axe-core — reason: pins hermetic boot, workspace tree, editor Esc focus return to #treeconfig and a live shell round trip
- `test/e2e/chrome.e2e.mjs` — verdict: keep — external: electron, chromium, linux-desktop, tmux, xterm.js, library:axe-core — reason: pins our title-row buttons, window-controls.mjs actions, drag region, focus ring and last terminal row; needs python3, libXtst and icewm or openbox
- `test/e2e/config-editor-actions.e2e.mjs` — verdict: keep — external: electron, chromium, linux-desktop, library:axe-core — reason: pins editor add, duplicate, remove, login shell, discard guard, missing file, stacked layout, server commands, schema hints and Ctrl+S
- `test/e2e/config-editor-exit.e2e.mjs` — verdict: keep — external: electron, chromium, linux-desktop — reason: pins exit-guard.mjs ask, keep, discard and wedged-renderer timeout for quit, restart and close; real process exits, timing budgets
- `test/e2e/config-editor-focus.e2e.mjs` — verdict: keep — external: electron, chromium, linux-desktop — reason: pins focus after Revert in the stacked layout and re-announcement of a repeated footer status
- `test/e2e/config-editor.e2e.mjs` — verdict: keep — external: electron, chromium, library:axe-core — reason: pins the launcher editor list, roving tabindex, argv parsing, validation, save, reorder and default contracts
- `test/e2e/config-schema.e2e.mjs` — verdict: keep — external: electron, chromium, library:axe-core — reason: pins the schema-driven General form, Advanced group and environment-override marker
- `test/e2e/debug-switch.e2e.mjs` — verdict: split — external: electron, chromium, tmux, xterm.js — reason: pins the opt-in debug switch in main.mjs and ports.mjs and data-renderer in panes.js; two titles assert Chromium behaviour only (the outward-address one skips with no non-loopback IPv4)
- `test/e2e/font-fallback.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, fonts — reason: pins that boot and terminal open survive a failed bundled font (public/core/fonts.js catch and fallback stack)
- `test/e2e/font-late.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, fonts — reason: pins onMonoFontLate re-measure (public/core/fonts.js, public/features/panes.js:115); slow by design (4.5 s font delay)
- `test/e2e/font-order.e2e.mjs` — verdict: keep — external: electron, chromium, fonts — reason: pins that public/app.js:35 awaits loadMonoFont before the tree is wired
- `test/e2e/font.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, fonts — reason: pins bundled face serving, @font-face descriptors, --font-mono order (also test/font-stack.test.mjs), terminal cell width and one face on all controls; overlaps test/font-stack.test.mjs "the token puts the bundled face first and keeps the system stack behind it"
- `test/e2e/idle-motion.e2e.mjs` — verdict: keep — external: electron, chromium, cw — reason: pins public/styles/sidebar.css stopping the hidden working-dot pulse, using captured cw fixtures; recalc-rate bound is timing sensitive
- `test/e2e/keep-awake.e2e.mjs` — verdict: keep — external: electron, chromium — reason: pins desktop-power.mjs (did-start-navigation main-frame release) and keep-awake.js with lib/keep-awake.js against the real powerSaveBlocker hook
- `test/e2e/keyboard.e2e.mjs` — verdict: keep — external: electron, chromium, xterm.js, tmux, linux-desktop — reason: pins our shortcut registry, main-process before-input-event actions and strip-order cycling with no leak into the terminal; slow (six titles each launch the app) and an after hook allows one input resend per run
- `test/e2e/long-press.e2e.mjs` — verdict: keep — external: electron, chromium — reason: pins public/core/long-press.js timing, touch-only filter and the swallowed click after a long press on a split button; pointer events are synthetic and timing is real
- `test/e2e/mac-titlebar.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, library:axe-core — reason: pins the mac-titlebar class and CSS drag row; macOS is faked through navigator.platform
- `test/e2e/notes-safety.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, library:axe-core — reason: pins data-loss guards in notes.js, notes.mjs and the exit guard; slow (fixed 500ms and 1s sleeps)
- `test/e2e/notes.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, library:axe-core — reason: pins scratch note create, save, conflict, close question, notesDir setting and save-on-quit
- `test/e2e/open-file.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, library:marked, library:sanitize-html, library:axe-core — reason: pins open-file.js dialog, shortcut and focus return, preview source toggle and reuse, and the phone width
- `test/e2e/pane-drag.e2e.mjs` — verdict: keep — external: chromium, electron, xterm.js, tmux — reason: pins pane-drag drop zones, mark geometry, Esc swallowing, lost-release recovery, in-group tab reorder and no click after drag; fresh launch per title so slow
- `test/e2e/pane-focus.e2e.mjs` — verdict: keep — external: electron, chromium — reason: pins the focused-pane border and header underline colours, 3:1 contrast and focus moving on click
- `test/e2e/pane-menu.e2e.mjs` — verdict: keep — external: chromium, electron, library:axe-core — reason: pins pane and tab menu entries, disabled states, keyboard route and focus return; context-menu key titles fall back to native input if page input opens nothing
- `test/e2e/pane-move.e2e.mjs` — verdict: keep — external: electron, chromium, tmux — reason: pins pane-move, swap and moveTabInGroup keeping sessions alive with one layout write and no duplicated pane; driven by module calls, slow (fresh launch per title)
- `test/e2e/pane-scenario.e2e.mjs` — verdict: keep — external: electron, chromium, tmux — reason: pins the menu-only split, move and swap story and that the arrangement is restored after reload
- `test/e2e/pane-tree.e2e.mjs` — verdict: keep — external: electron, chromium — reason: pins detachLeaf, swapPanes, insertSplit and closeTab-with-keep semantics through our own modules
- `test/e2e/panel-alignment.e2e.mjs` — verdict: keep — external: electron, chromium — reason: pins our CSS aligning the collapsed Cockpit and Servers separators within 1px
- `test/e2e/preview-links.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, library:marked, library:sanitize-html — reason: pins Ctrl-click path links in panes.js and lib/preview-links.js, preview focus, move, key forwarding and restore in preview.js
- `test/e2e/preview.e2e.mjs` — verdict: keep — external: electron, chromium, library:marked, library:sanitize-html, library:axe-core — reason: pins preview.js sandbox, refresh, scroll and link rules and preview.mjs and preview-render.mjs sanitizing and root containment
- `test/e2e/resume.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, claude-code, library:axe-core — reason: pins ended-pane banners, resume through /api/terminals/resume and the captured Claude session file shape (test/fixtures/claude_session_file.json); slow (waits up to 20s)
- `test/e2e/server-availability.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, library:axe-core — reason: pins servers-api.mjs command availability resolved in the server's project directory and launch from it
- `test/e2e/servers-keys.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js — reason: pins our Ctrl+Tab and Ctrl+PageUp/Down routing between the Servers drawer and work tabs
- `test/e2e/servers-reattach.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, library:axe-core — reason: pins restoreServers in servers.js and the one-running-copy rule in servers-api.mjs against real tmux
- `test/e2e/split-divider.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, fonts, library:axe-core — reason: pins separator ARIA values, key and drag and touch bounds, restored ratio, 24px target and narrow layout; touch is emulated over CDP and live-terminal contrast depends on the shell prompt
- `test/e2e/status-colours.e2e.mjs` — verdict: keep — external: electron, chromium, cw, library:axe-core — reason: pins rail.js status words and lamp text alternatives over captured cw fixtures, plus light and dark rail accessibility
- `test/e2e/tab-close.e2e.mjs` — verdict: keep — external: electron, tmux, chromium, library:axe-core — reason: pins the close flow (activity check, confirm dialog, kill, failure and 404 handling) for button, middle-click and shortcut
- `test/e2e/tab-overflow-focus.e2e.mjs` — verdict: keep — external: electron, chromium — reason: pins tab-overflow.js handing focus from a hidden scroll arrow to the add button; slow (opens 12 shells)
- `test/e2e/tab-ownership.e2e.mjs` — verdict: keep — external: electron, chromium — reason: pins single tablist ownership via aria-owns when a tab changes workspace group, checked in the DOM and the accessibility tree
- `test/e2e/tab-session.e2e.mjs` — verdict: keep — external: electron, chromium, xterm.js, tmux, library:axe-core — reason: pins tab rename by menu, double-click and F2 with persistence, and Shift+Enter sending ESC CR once
- `test/e2e/tabs.e2e.mjs` — verdict: keep — external: chromium, electron, linux-desktop, library:axe-core — reason: pins overflow arrows, wheel scroll, scroll-into-view, middle-click close and hand-only group folding; slow. Flaky under #45, in the title "overflowing tabs: arrows, wheel, Ctrl+1 / Ctrl+9 and middle-click" only: lines 81 and 82 read the arrows' disabled state straight after scrollLeft = 0 on line 77, while public/features/tab-overflow.js updates it in a requestAnimationFrame, and the axe scan on line 89 needs the same settled state; overlaps test/e2e/tab-overflow-focus.e2e.mjs "a focused scroll arrow that disappears hands focus to the + button"
- `test/e2e/template-arguments.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, cw, library:axe-core — reason: pins launch-inputs.js dialog, argv containment of template values, narrow-window fit and Escape focus return; its afterEach wait for a 1280 px window times out in some environments (#28)
- `test/e2e/terminal-exit.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, library:axe-core — reason: pins command exit falling back to a login shell, tab close, and the exited-server relaunch banner in the same session
- `test/e2e/terminal-input.e2e.mjs` — verdict: keep — external: electron, chromium, xterm.js, tmux — reason: pins the input buffer while the socket connects (order, failure, overflow, replacement socket) using a stand-in WebSocket
- `test/e2e/terminal-mouse.e2e.mjs` — verdict: keep — external: chromium, tmux, xterm.js, electron, linux-desktop — reason: pins tmux.conf mouse bindings, OSC 52 clipboard write, the copy shortcut and Ctrl-click link opening
- `test/e2e/terminal-renderer.e2e.mjs` — verdict: keep — external: xterm.js, chromium, electron — reason: pins that panes.js loads the WebGL addon and the terminal stays usable; runs on SwiftShader software GL and the MacIntel platform override does not affect renderer selection
- `test/e2e/terminal-scroll-typing.e2e.mjs` — verdict: keep — external: electron, tmux, xterm.js, chromium — reason: pins pty-input.mjs copy-mode cancel on typed keys and tmux.conf wheel and alternate-screen bindings
- `test/e2e/theme.e2e.mjs` — verdict: keep — external: electron, chromium, linux-desktop, tmux, xterm.js, library:axe-core — reason: pins appearance.theme across page, terminal, board and preview, plus desktop-theme.mjs gsettings fallback

## Split and delete detail

Tab-separated: the outcome, then the title as written in the source. No file or title is `delete`: no test was found that pins no contract of ours, asserts nothing our code relies on and is repeated elsewhere. No title is `divide`.

### test/e2e/a11y-dark.e2e.mjs

```titles test/e2e/a11y-dark.e2e.mjs
demote	${scheme}: the colour scheme under test is really applied
keep	${scheme}: main window and an expanded nested tree have no violations
keep	${scheme}: a tab strip with several groups, one folded, has no violations and holds real tabs
keep	${scheme}: the Servers drawer with a server view has no violations
keep	${scheme}: the launcher menu has no violations
keep	${scheme}: hovered controls keep AA text contrast
keep	${scheme}: the config editor has no violations
keep	${scheme}: keyboard-only pass: every Tab stop has a focus ring and a 24x24 target
```

The titles are declared in `test/e2e/a11y-kit.mjs`, which both scheme files run. The demoted title asserts `matchMedia` after `emulateMedia`, so it runs no line of ours. `public/styles/tokens.css:91` and `public/features/board-scene.js:31` rely on that media query. In this file it also guards that the sweep really is dark: see point 1 for the operator's review.

### test/e2e/a11y.e2e.mjs

```titles test/e2e/a11y.e2e.mjs
demote	${scheme}: the colour scheme under test is really applied
keep	${scheme}: main window and an expanded nested tree have no violations
keep	${scheme}: a tab strip with several groups, one folded, has no violations and holds real tabs
keep	${scheme}: the Servers drawer with a server view has no violations
keep	${scheme}: the launcher menu has no violations
keep	${scheme}: hovered controls keep AA text contrast
keep	${scheme}: the config editor has no violations
keep	${scheme}: keyboard-only pass: every Tab stop has a focus ring and a 24x24 target
```

The titles are declared in `test/e2e/a11y-kit.mjs`, which both scheme files run. The demoted title asserts `matchMedia` after `emulateMedia`, so it runs no line of ours. `public/styles/tokens.css:91` and `public/features/board-scene.js:31` rely on that media query. See point 1 for the operator's review before moving it.

### test/e2e/debug-switch.e2e.mjs

```titles test/e2e/debug-switch.e2e.mjs
keep	the DevTools Protocol answers on loopback and lists the cockpit window
demote	the DevTools Protocol does not answer on this machine's other addresses
demote	performance metrics are readable over the protocol
keep	a mounted terminal pane says which renderer it ended on
```

- "does not answer on this machine's other addresses": `main.mjs:42` restates Chromium's loopback default, so the test passes with that line removed. The README's live-diagnosis section relies on the behaviour. It skips on a machine with no non-loopback IPv4 address.
- "performance metrics are readable over the protocol": asserts CDP's own metrics. The README's live-diagnosis section relies on them, and `test/e2e/idle-motion.e2e.mjs` also reads `RecalcStyleCount`.
- The two kept titles pin our opt-in switch and our `data-renderer` attribute.

### test/preflight.test.mjs

```titles test/preflight.test.mjs
keep	tmux version parsing: release, letter suffix, next-, and unparseable
keep	python version parsing
keep	atLeast compares major then minor, not lexically (3.10 is newer than 3.9)
keep	preflight: everything present is clean, including the macOS system python 3.9
keep	preflight: missing or too-old tmux is fatal, with a Mac-aware hint
keep	preflight: an unreadable tmux version warns instead of blocking
keep	preflight: python3 missing or older than 3.9 is fatal
keep	preflight: claude missing is only a warning (presets show 'not installed')
keep	a command that exits non-zero counts as missing
keep	installHint differs by platform
keep	cli: --version prints the package version; --help prints usage
keep	cli: --check fails with an actionable message when tmux and python3 are not on PATH
keep	cli: launching without tmux refuses before opening any window
keep	pty_bridge.py stays importable on Python 3.9 (macOS system python): annotations must be lazy
keep	preflight: a timeout is a warning, not 'not found' (a cold python3/claude on a loaded Mac is slow, not missing)
keep	preflight: tmux exiting non-zero says so instead of claiming it is missing
keep	preflight: python3 failing (the macOS stub without the command line tools) points at xcode-select
keep	electron check: finds the binary the way Electron's installer lays it out, without loading electron
keep	electron check: a missing binary is fatal and says how to get it, naming the real install script
keep	electron check: ignore-scripts is mentioned when npm says it is set
keep	electron check: ignore-scripts is not mentioned when npm says false, fails, is absent or is slow
keep	electron check: an npm warning on stderr does not hide that ignore-scripts is set
keep	electron check: the opt-out and override variables change the advice and never probe npm
keep	electron check: after a tried download only the manual command is offered
keep	electron check: a present binary never spawns npm
demote	the electron package has no install script, so a fresh install has no binary
keep	electron check: ELECTRON_OVERRIDE_DIST_PATH is honoured, as Electron's own lookup does
keep	cli: --check always reports Electron (ok where it is installed, FAIL where it is not, e.g. CI)
keep	cli: a missing Electron binary fails --check fast with a fix and no download attempt
```

The demoted title reads only `electron/package.json` and asserts it has no `scripts`. `preflight.mjs` (the missing-binary message), `electron-repair.mjs` and the README's Install section rely on that being true. Everything else runs our checks.

## Axe scans

_To be filled._

## Duplicate axe scans

_To be filled._

## Machine-dependent results

_To be filled._

## Files that are not test files

_To be filled._
