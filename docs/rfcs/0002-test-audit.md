# RFC 0002 test audit

- **Ticket:** #118 (RFC 0002, X1)
- **Audited commit:** `0135ae99a91ae368a5ecf0369896d31dd55a6b8e`
- **Status:** reviewed and approved 2026-12-22, applied by #121 (see "X4 outcome" at the end)
- **Scope:** 167 test files, 151 distinct axe scan variants at 128 call sites. This document changes no test; X4 carries out the reviewed verdicts.
- **Method:** every file was read in full and classified per title. The audit is a reading of the source: no test was run for it.

**Totals by verdict**
- keep: 163 (102 unit, 61 e2e)
- split: 4 (1 unit, 3 e2e)
- demote: 0 (0 unit, 0 e2e)
- delete: 0 (0 unit, 0 e2e)

**Duplicate axe scans:** 3 groups, 4 scans that may be collapsed.

## Points for the operator's review

1. **The dark sweep loses its guard if the colour-scheme title moves alone.** `${scheme}: the colour scheme under test is really applied` asserts only that Playwright's emulation reaches `matchMedia`, so the rubric makes it `demote`. It is also the only direct check in the sweep that the dark run scans a dark page. X4 should move the assertion into the kit's `before` (or its first scan test) in the same change, or defer this one.
2. **A security-related check moves to the external tier.** "the DevTools Protocol does not answer on this machine's other addresses" is `demote` by the RFC's own example: `main.mjs:42` only restates Chromium's default. After X4 it no longer runs on every push.
3. **Judgement calls kept rather than demoted or divided:**
   - `test/tmux-conf.test.mjs` "the operand counter sees nesting" tests only that file's own helper. It stops the real check from passing on nothing.
   - `test/board-art-api.integration.test.mjs` contains an assertion about the test's own Home fixture. It was read as a precondition of the test around it, not as a second test.
4. **Weak or misnamed tests, all `keep`.** They run our code, so the rubric keeps them, but they prove less than their titles say. Strengthening them is outside X4 as written:
   - `test/board-art-transport.test.mjs`: the identity-encoding title accepts any rejection, and its bodies are invalid JSON in any case.
   - `test/cw-projection.test.mjs` "a task row's own stage wins; unknown stages read null, not an exception" asserts only that nothing throws.
   - `test/e2e/notes-safety.e2e.mjs` "a terminal opened from a new note starts in the workspace root" never checks the directory.
   - `test/e2e/terminal-renderer.e2e.mjs` "a Mac terminal uses WebGL and remains interactive": the platform override does not affect which renderer is chosen.
   - `test/launcher.integration.test.mjs` "a preset whose own PATH omits /usr/bin still launches (env is found by absolute path)": the title describes an older mechanism.
   - `test/e2e/chrome.e2e.mjs` "controls exist only in the desktop window, not in the browser UI" toggles the body class by hand.
5. **A near-duplicate the operator may still choose to collapse:** `test/e2e/boot.e2e.mjs:36` against the light run of `test/e2e/a11y-kit.mjs:121`. The second covers every kind of element in the first and adds an expandable tree row, so the states are not equal and the rubric does not group them.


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
- `test/board-browser-art.test.mjs` — verdict: keep — external: art-service, chromium, node — reason: pins public/features/board-art.js and board-bitmap-cache.js demand, decode concurrency, shared allowance and handle closing against a test double
- `test/board-browser-live-art.test.mjs` — verdict: keep — external: art-service, chromium, node — reason: pins public/features/board-art.js live-family staging, retry, budget and hide or reopen behaviour; relies on short 30 ms real-time sleeps
- `test/board-cw-payload.test.mjs` — verdict: keep — external: cw — reason: pins cw_feed.mjs getRail vs get (rail omits board, one shared refresh, full terminalEvidence retained, recovery); all four cw sources are overridden with inline data
- `test/board-evolution-diff.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/diff.js and evolution.js condition precedence, tiers, wear, composite keys and event shapes; overlaps test/board-snapshot-step.test.mjs "A2 JSON tuple keys distinguish the exact client-first delimiter collision"
- `test/board-idle.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/idle.js form collapse, identity bytes, gait profile table, prototype-key rejection and offsets
- `test/board-input.test.mjs` — verdict: keep — external: cw, claude-code — reason: pins public/lib/board/input.js poll settlement and validation with core/state.js defaults, list.js and snapshot.js adaptation, and cw-projection.mjs buildView board mode
- `test/board-layout.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/layout.js band constants, roster hit gaps, overflow capacity, hit testing and placement order
- `test/board-list.test.mjs` — verdict: keep — external: cw — reason: pins public/lib/board/list.js retention, departure, gate and status-text rules, plus one path through cw_feed.mjs and step.js
- `test/board-moments-replay.test.mjs` — verdict: keep — external: node — reason: pins public/lib/board/step.js HATCH, UNFOLD, FOLD and interaction continuity, and replay determinism through test/replay/board-moments.mjs (first title spawns three node processes)
- `test/board-moments.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/step.js pose timelines (EVOLVE, DEVOLVE, FOLD, pulses, crowns, shift) with layout.js and identity.js
- `test/board-navigation.test.mjs` — verdict: keep — external: claude-code — reason: pins public/lib/board/navigation.js agent matching, split threshold, role-target gating and staleness, and public/lib/claude-agent.js identity lookup
- `test/board-scene.test.mjs` — verdict: keep — external: node — reason: pins public/lib/board/scene.js and scene-geometry.js paint order, pick priority, fitted bounds and scheduling over step.js frames; two crowded-layout titles sweep many samples and are likely the slower ones (not measured)
- `test/board-schedule.test.mjs` — verdict: keep — external: none — reason: pins public/features/board-schedule.js frame cap, hidden cancellation, stale-callback discard and deadline wake using a fake timer
- `test/board-snapshot-step.test.mjs` — verdict: keep — external: cw — reason: pins public/lib/board/snapshot.js adaptation and step.js baseline, ordinal, expiry, immutability and target-clearing rules, partly through cw_feed.mjs; overlaps test/board-evolution-diff.test.mjs "direct A2 delimiter-collision identities retain separate terminal outcomes"
- `test/board-waiting-legend.test.mjs` — verdict: keep — external: none — reason: pins public/lib/board/waiting.js ledger and thresholds and legend.js 90 second roll, plus one step.js sampling case
- `test/check-ratchets.test.mjs` — verdict: keep — external: git, node — reason: runs scripts/check-ratchets.mjs and lib/axe-allowlist.mjs in throwaway repos (allowlist shrink-only, exit 2 without merge base); test/ratchet.test.mjs "size check: no origin/main means exit 2, never a pass" and "an added key fails" pin the shared git-files and ratchet libs
- `test/claude-agents.test.mjs` — verdict: keep — external: cw, claude-code — reason: claude-agents.mjs identity validation for feed bindings (via cw_feed.mjs), agents-reader cache, inflight sharing, error recovery and connect-time identity guard
- `test/claude-sessions.test.mjs` — verdict: keep — external: claude-code — reason: claude-sessions.mjs mapping, filtering, staleness window and trusted flag over captured session files; the unreadable-directory assertion is skipped when run as root
- `test/cli-launcher.test.mjs` — verdict: keep — external: node, linux-desktop, macos — reason: bin/cw-cockpit.mjs launcher-flag wiring, exit codes and no login shell; .desktop tests are Linux-only (one also needs a shell-safe checkout path) and the three login-shell tests run only on macOS; overlaps test/launcher-install-linux.test.mjs "uninstall: removes the Linux .desktop entry it wrote, then reports nothing to do", test/launcher-install-linux.test.mjs "Linux: a .desktop file it did not write is never overwritten or deleted"
- `test/command-availability.test.mjs` — verdict: keep — external: node — reason: launcher.mjs commandAvailable resolves relative programs against the project directory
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
- `test/keep-awake-page.test.mjs` — verdict: keep — external: claude-code — reason: pins what public/features/keep-awake.js sends to the desktop bridge and when; overlaps test/keep-awake.test.mjs "while-working does not hold on a poll that failed; an unknown mode is off"
- `test/keep-awake.test.mjs` — verdict: keep — external: claude-code — reason: pins public/lib/keep-awake.js hold rule and that config.schema.json offers the same modes and default; overlaps test/keep-awake-page.test.mjs "a failed agents poll holds nothing under while-working"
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
- `test/main-actions.test.mjs` — verdict: keep — external: electron — reason: pins main-actions.mjs run() main-scope allowlist and exit-guard deferral for reload, quit and restart
- `test/move-menu.test.mjs` — verdict: keep — external: none — reason: pins paneMenuModel and tabMenuModel in public/lib/move-menu.js
- `test/notes.test.mjs` — verdict: keep — external: node — reason: pins notes.mjs, notes-api.mjs and public/lib/notes.js (name allowlist, conflict on changed file, symlink refusal, LAN and origin guards)
- `test/osc52.test.mjs` — verdict: keep — external: tmux, xterm.js — reason: pins clipboardWrite in public/lib/osc52.js, including never answering a clipboard read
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
- `test/pty-input-classify.test.mjs` — verdict: keep — external: xterm.js — reason: pty-input.mjs classifyInput separates keys from mouse, focus and terminal replies
- `test/pty-input.test.mjs` — verdict: keep — external: tmux — reason: pty-input.mjs copy-mode cancel gate ordering, retry, timeout, dispose and tmuxCancelScroll argv and outcomes with fakes
- `test/ratchet.test.mjs` — verdict: keep — external: git, node — reason: pins scripts/lib/ratchet.mjs and scripts/check-size-budget.mjs end to end; test/check-ratchets.test.mjs "ratchets: recording a new violation fails" covers the same shared libs through the other script
- `test/records-config.test.mjs` — verdict: keep — external: claude-code — reason: records-config.mjs keeps records and Claude files to the default tmux socket unless paths are explicit
- `test/resume-plan.test.mjs` — verdict: keep — external: node, claude-code — reason: resume-plan.mjs resume argv rewriting, contained directory choice and launcher refusals
- `test/resume.test.mjs` — verdict: keep — external: none — reason: public/lib/resume.js ended-pane wording, entry cleaning and comparison
- `test/server-config.test.mjs` — verdict: keep — external: node — reason: server-config.mjs schema parity, validation, fail-closed loading and save through config-editor.mjs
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
- `test/tab-session-lib.test.mjs` — verdict: keep — external: claude-code — reason: pins tab-name.js, terminal-keys.js and the closeTargets, closeWarning and endFailure helpers of tab-close.js
- `test/template-values.test.mjs` — verdict: keep — external: none — reason: pins placeholder parsing and shell-free substitution in public/lib/template-values.js (also reached through launcher-templates.test.mjs); overlaps test/launcher-templates.test.mjs "tmux.launch substitutes dynamic values as argv text and refuses missing values"
- `test/terminal-activity.test.mjs` — verdict: keep — external: node — reason: terminal-activity.mjs process parsing and busy rules and the terminals-api.mjs activity route; one test reads the real ps table (ps has no rubric name); overlaps test/terminals-resume.integration.test.mjs "the activity route reads a real terminal: idle, then running, behind the same guards"
- `test/terminals-api.test.mjs` — verdict: keep — external: tmux, claude-code — reason: terminals-api.mjs record, resume, kill, attach-end verdict, guards and log-once with a stub tmux and the captured session file; overlaps test/terminals-resume.integration.test.mjs "launch records at once; a dead tmux server leaves it resumable; resume keeps the name; kill forgets", test/terminals-resume.integration.test.mjs "without shell access (a LAN bind) the route refuses and the list is empty"
- `test/terminals-resume.integration.test.mjs` — verdict: keep — external: tmux, node, python, library:ws — reason: server.mjs record, resume, kill, dead-server detection and activity route over real tmux; all tests skipped without tmux; overlaps test/terminals-api.test.mjs "killing a terminal forgets it; a failed kill keeps the record", test/terminals-api.test.mjs "without shell access the list is empty, tmux is not asked, and nothing is recorded", test/terminal-activity.test.mjs "the activity route names what runs in each asked-for terminal"
- `test/tmux-conf.test.mjs` — verdict: keep — external: tmux — reason: our tmux.conf gives logical operators exactly two operands, the limit in tmux 3.4 (calibration anchor); one title tests only the file's own operand counter
- `test/values.test.mjs` — verdict: keep — external: none — reason: pins plural, pluralNoun and isObject in public/lib/values.js
- `test/window-controls.test.mjs` — verdict: keep — external: electron — reason: pins window-controls.mjs action allowlist, sender and origin filtering (also test/ipc.test.mjs) and window-state push; overlaps test/ipc.test.mjs "onFromPage drops a message from another sender", test/ipc.test.mjs "onFromPage drops a message from a frame on another origin, or with no frame"

### E2E

- `test/e2e/a11y-dark.e2e.mjs` — verdict: split — external: electron, chromium, tmux, xterm.js, library:axe-core, library:playwright — reason: dark run of a11y-kit.mjs: pins our ARIA, contrast, focus rings, 24px targets and axe cleanliness; only the colour-scheme title asserts emulation alone (demote)
- `test/e2e/a11y.e2e.mjs` — verdict: split — external: electron, chromium, tmux, xterm.js, library:axe-core, library:playwright — reason: light run of a11y-kit.mjs: pins our ARIA, contrast, focus rings, 24px targets and axe cleanliness; only the colour-scheme title asserts emulation alone (demote)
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
- `test/e2e/font-late.e2e.mjs` — verdict: keep — external: electron, chromium, tmux, xterm.js, fonts — reason: pins onMonoFontLate re-measure (public/core/fonts.js, public/features/panes.js:115); font held until the terminal has opened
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
- `test/e2e/tabs.e2e.mjs` — verdict: keep — external: chromium, electron, linux-desktop, library:axe-core — reason: pins overflow arrows, wheel scroll, scroll-into-view, middle-click close and hand-only group folding; slow. The flake seen under #45 was a race in the test (arrow state read before the frame that updates it), fixed by #124; overlaps test/e2e/tab-overflow-focus.e2e.mjs "a focused scroll arrow that disappears hands focus to the + button"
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

The demoted title reads only `electron/package.json` and asserts it has no `scripts`. `preflight.mjs` (the missing-binary message), `electron-repair.mjs` and the README's Install section rely on that being true. Everything else runs our checks. X3 moved this title to `test/external/preflight.external.mjs`.

## Axe scans

One line per distinct executed variant, so a call site inside a loop appears more than once. States were traced from the source and not observed in a run; words such as "expected", "inferred" and "not asserted" mark what the code does not settle.
- `test/e2e/a11y-kit.mjs:121` — label: main — run by: light: main window and an expanded nested tree have no violations — state: settled boot, no tabs (empty-state text), tree root expanded with ws-a collapsed (aria-expanded false), ws-b and ws-c, Cockpit rail closed, Servers drawer closed, cw status failed, no dialog, no focus — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: menu-bar-at-rest
- `test/e2e/a11y-kit.mjs:121` — label: main — run by: dark: main window and an expanded nested tree have no violations — state: settled boot, no tabs (empty-state text), tree root expanded with ws-a collapsed (aria-expanded false), ws-b and ws-c, Cockpit rail closed, Servers drawer closed, cw status failed, no dialog, no focus — theme: dark — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/a11y-kit.mjs:127` — label: tree-nested — run by: light: main window and an expanded nested tree have no violations — state: ws-a and sub expanded showing deep, ws-b, ws-c, focus and hover on the sub row button, no tabs, drawer and rail closed — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/a11y-kit.mjs:127` — label: tree-nested — run by: dark: main window and an expanded nested tree have no violations — state: ws-a and sub expanded showing deep, ws-b, ws-c, focus and hover on the sub row button, no tabs, drawer and rail closed — theme: dark — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/a11y-kit.mjs:148` — label: tabs — run by: light: a tab strip with several groups, one folded, has no violations and holds real tabs — state: 5 shell tabs in groups ws-a, ws-b, ws-c, ws-a group folded, last ws-b tab active with live terminal, focus and hover on the ws-a group toggle, tree nested expanded, drawer closed — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/a11y-kit.mjs:148` — label: tabs — run by: dark: a tab strip with several groups, one folded, has no violations and holds real tabs — state: 5 shell tabs in groups ws-a, ws-b, ws-c, ws-a group folded, last ws-b tab active with live terminal, focus and hover on the ws-a group toggle, tree nested expanded, drawer closed — theme: dark — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/a11y-kit.mjs:157` — label: servers — run by: light: the Servers drawer with a server view has no violations — state: previous 5 tabs with folded ws-a, Servers drawer open with one Test server tab and live server terminal, exact focus not asserted — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/a11y-kit.mjs:157` — label: servers — run by: dark: the Servers drawer with a server view has no violations — state: previous 5 tabs with folded ws-a, Servers drawer open with one Test server tab and live server terminal, exact focus not asserted — theme: dark — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/a11y-kit.mjs:166` — label: menu — run by: light: the launcher menu has no violations — state: new-tab launcher menu open from #addtab, 5 tabs with folded ws-a and live terminal, Servers drawer closed with server still running — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/a11y-kit.mjs:166` — label: menu — run by: dark: the launcher menu has no violations — state: new-tab launcher menu open from #addtab, 5 tabs with folded ws-a and live terminal, Servers drawer closed with server still running — theme: dark — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/a11y-kit.mjs:188` — label: config-editor — run by: light: the config editor has no violations — state: Launchers modal, items General and Shell, Shell (default) selected and focused, clean, one launcher so Remove and Move disabled, validation not awaited, behind it 5 tabs with folded group and nested tree — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/a11y-kit.mjs:188` — label: config-editor — run by: dark: the config editor has no violations — state: Launchers modal, items General and Shell, Shell (default) selected and focused, clean, one launcher so Remove and Move disabled, validation not awaited, behind it 5 tabs with folded group and nested tree — theme: dark — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/appearance.e2e.mjs:75` — label: appearance-fields — run by: a configured font and size reach the tree and every terminal — state: Launchers modal on General (clicked), Font "DejaVu Sans Mono" and text size 18 filled, Advanced collapsed, clean, editor drawn in DejaVu, one alpha shell tab behind — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: dialog[open] — group: none
- `test/e2e/art-setting.e2e.mjs:40` — label: invalid art origin — run by: save a board art server in General and use it on the next launch — state: config editor dialog open on General, art URL input aria-invalid with inline error, Save disabled, focus in input — theme: dark — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/art-setting.e2e.mjs:45` — label: art server setting — run by: save a board art server in General and use it on the next launch — state: config editor General, valid URL, restart note, Save enabled, focus in input — theme: dark — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/art-setting.e2e.mjs:74` — label: phone art server — run by: save a board art server in General and use it on the next launch — state: second launch, board tab behind, config editor General with saved URL scrolled into view, no validation error — theme: light — viewport: 390x844 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-connection.e2e.mjs:124` — label: board-identity-recovery-banner — run by: board pane recovers from pre-open identity rejection using its original UUID — state: two tabs, Claude pane active with focused Could not connect recovery banner and unconnected terminal, board hidden — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-connection.e2e.mjs:284` — label: board-ordinary-child-exit — run by: a reported Claude child exit removes the pane and clears its manual shortcut — state: cockpit rail drawer open, one board tab, ticket 67 expanded, manual link label gone, no visible banner, no terminal, focus not asserted — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-connection.e2e.mjs:373` — label: board-transport-drop-banner — run by: a client-side socket drop keeps the child alive and keyboard reattaches the same identity — state: page reloaded, cockpit rail drawer open, two tabs, Claude pane active with terminal output and focused connection closed banner, board hidden — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-kit.mjs:309` — label: phone-board-menu-shell-disabled — run by: phone touch menu keeps Squad board available on the shell-disabled LAN companion (exercisePhoneBoardMenu) — state: separate LAN phone window with touch emulation, new-tab menu open after launcher redraw, Squad board item and terminals-disabled notice, no scratch note item, no tabs, no terminal — theme: light — viewport: 390x844 at 100%, coarse pointer — motion: normal — scope: document — group: none
- `test/e2e/board-kit.mjs:312` — label: phone-board-menu-shell-disabled-dark — run by: exercisePhoneBoardMenu — state: same open LAN menu as line 309 in dark — theme: dark — viewport: 390x844 at 100%, coarse pointer — motion: normal — scope: document — group: none
- `test/e2e/board-kit.mjs:334` — label: phone-board-single-selection-dark — run by: exercisePhoneBoardMenu — state: LAN phone, one board tab, alpha 64 collapsed and beta 65 expanded after touch, no art, no terminal — theme: dark — viewport: 390x844 at 100%, coarse pointer — motion: normal — scope: document — group: none
- `test/e2e/board-kit.mjs:337` — label: phone-board-single-selection-light — run by: exercisePhoneBoardMenu — state: same as line 334 in light — theme: light — viewport: 390x844 at 100%, coarse pointer — motion: normal — scope: document — group: none
- `test/e2e/board-kit.mjs:379` — label: board-scroll-preserved — run by: scrolled removals and inserts preserve the surviving anchor and keep successor focus visible (exerciseBoardScrollPreservation) — state: one board tab, about 42 collapsed alpha rows, list scrolled with ticket 20 near top, no selection, no row focus set, no art — theme: light — viewport: 1200x750 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-kit.mjs:398` — label: board-scroll-successor-focus — run by: exerciseBoardScrollPreservation — state: one board tab, long collapsed list scrolled, ticket 22 row holds keyboard focus at bottom edge, no art — theme: light — viewport: 1200x750 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-list.e2e.mjs:74` — label: board-restarted-stale-gate — run by: Status gates survive a restart, then selected authoritative loss is announced once — state: one Squad board tab, one alpha ticket 64 row expanded (reviewing Stale, gate blocked Stale, operator hold detail), provisional roster and status source failed, no art, focus on clicked row — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-list.e2e.mjs:83` — label: board-fresh-status-cleared — run by: Status gates survive a restart, then selected authoritative loss is announced once — state: one board tab, ticket 64 expanded with reviewing status and fine attention, gate detail cleared, no art, focus on row — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-list.e2e.mjs:115` — label: board-selected-ticket-loss — run by: Status gates survive a restart, then selected authoritative loss is announced once — state: one board tab, no ticket rows, departure announcement in live region, banner Ticket data unavailable with Tasks error, focus on pane heading — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-list.e2e.mjs:222` — label: duplicate-ticket-loss-focus — run by: duplicate ticket IDs keep independent selection, and authoritative loss preserves focus — state: one board tab, only beta ticket 64 row, collapsed and focused, alpha departure announcement in live region, no banner asserted, no art — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-list.e2e.mjs:316` — label: board-invalid-publication — run by: session role identities become last known on failure and stay safe after reopen — state: one board tab, alpha ticket 64 expanded with stale facts, Last known role identities, Disconnected banner with invalid publishedAt, focus on row, no art — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-list.e2e.mjs:349` — label: board-roles-last-known — run by: session role identities become last known on failure and stay safe after reopen — state: one board tab after close and shortcut reopen, ticket 64 expanded with stale facts, Last known roles, banner Disconnected HTTP 502, focus not asserted here (row expected), no art — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-list.e2e.mjs:395` — label: board-waiting-with-diagnostic — run by: an unopened board has no subscriptions, and cached reopen seeds the last live paired poll — state: page reloaded, one board tab after close and shortcut reopen, alpha ticket 64 pending and expanded with Waiting Transit, banner Tasks unavailable, focus not asserted, no art — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-live-art.e2e.mjs:159` — label: live-art-base — run by: live art waits for evolution, holds through whiteout, and releases on hide and close — state: two tabs, board split beside a live shell with echo output, ticket 63 running and expanded with keyboard focus, base art — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-live-art.e2e.mjs:166` — label: live-art-held — run by: live art waits for evolution, holds through whiteout, and releases on hide and close — state: same split, ticket 63 blocked_on_user at impl, expanded, canvas at whiteout — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-live-art.e2e.mjs:183` — label: live-art-revealed — run by: live art waits for evolution, holds through whiteout, and releases on hide and close — state: same split, ticket 63 running, expanded with keyboard focus, live art — theme: dark — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-live-art.e2e.mjs:204` — label: live-art-offline — run by: live art waits for evolution, holds through whiteout, and releases on hide and close — state: board closed and reopened as own third tab beside two shell tabs, live family 404 so base art, selection and focus not asserted — theme: dark — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-live-art.e2e.mjs:270` — label: live-art-phone-reduced — run by: HTTP LAN touch demand and reduced-motion selection, with disabled silhouettes on reopen — state: LAN phone window, one board tab, ticket 63 running at impl and expanded by touch, live art — theme: dark — viewport: 390x844 at 100%, coarse pointer — motion: reduced — scope: document — group: none
- `test/e2e/board-live-art.e2e.mjs:281` — label: live-art-phone-disabled — run by: HTTP LAN touch demand and reduced-motion selection, with disabled silhouettes on reopen — state: LAN phone, board closed and reopened with art 503 so silhouettes, ticket 63 row, selection not asserted — theme: dark — viewport: 390x844 at 100%, coarse pointer — motion: reduced — scope: document — group: none
- `test/e2e/board-live-art.e2e.mjs:312` — label: live-art-late-held — run by: a candidate arriving during a held evolution waits for the next event — state: fresh launch, one board tab, ticket 63 blocked_on_user collapsed, canvas at whiteout with base family, no terminal — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-live-art.e2e.mjs:324` — label: live-art-late-revealed — run by: a candidate arriving during a held evolution waits for the next event — state: one board tab, ticket 63 running collapsed, base art, no terminal — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-live-art.e2e.mjs:334` — label: live-art-later-event — run by: a candidate arriving during a held evolution waits for the next event — state: one board tab, ticket 63 running at review collapsed, live art — theme: dark — viewport: default window 1280x800 at 100% — motion: reduced — scope: document — group: none
- `test/e2e/board-manual-link.e2e.mjs:50` — label: board-ended-terminal-link-cleared — run by: a linked terminal clears its shortcut on exit and offers recovery on a resumed socket drop — state: two tabs, board active with ticket 67 expanded and Link orchestrator offered, no linked label, alpha shell hidden in other tab after tmux server killed (ended, resume offered) — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-manual-link.e2e.mjs:67` — label: board-resumed-terminal-disconnected — run by: a linked terminal clears its shortcut on exit and offers recovery on a resumed socket drop — state: two tabs, resumed alpha shell pane active with xterm and connection closed reattach banner, board hidden in other tab, focus on banner expected but not asserted — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-manual-link.e2e.mjs:112` — label: board-manual-link-picker — run by: manual orchestrator link only focuses an existing work pane and is window-local — state: two tabs (beta shell, and board split with live alpha shell), ticket 67 expanded, link picker menu open with shell entries and keyboard focus in menu — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-manual-link.e2e.mjs:117` — label: board-manual-link-linked — run by: manual orchestrator link only focuses an existing work pane and is window-local — state: split board and live alpha terminal, beta tab hidden, ticket 67 expanded showing Linked by you with Open linked pane, Change and Unlink, scrolled to it — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-manual-link.e2e.mjs:155` — label: board-manual-link-unlinked — run by: manual orchestrator link only focuses an existing work pane and is window-local — state: split board and live terminal, ticket 68 for alpha (expanded) and beta (collapsed), Link orchestrator offered after unlink, scrolled to it, departure of 67 likely in live region — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation-kit.mjs:150` — label: board-expired-in-transit — run by: verified Open stays on the board after ${cause} (transit expiry) — state: one board tab, ticket 67 expanded, Squad board data is stale action status, no terminal — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation-kit.mjs:157` — label: board-open-cancelled — run by: verified Open stays on the board after ${cause} (tab switch) — state: cockpit rail drawer open, two tabs, board active with ticket 67 expanded and row focused, empty action status, other Claude pane terminal hidden — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation-kit.mjs:241` — label: board-conflicting-surfaces — run by: contradictory current surfaces disable both verified actions on first disclosure — state: one board tab, ticket 67 expanded by Enter on row, both Open buttons disabled, Link orchestrator visible, no terminal — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation-kit.mjs:313` — label: board-reverted-binding — run by: an accepted binding change prevents focus even if the original binding returns — state: two tabs, board active with ticket 67 expanded and session changed status scrolled into view after keyboard Open, Claude pane terminal hidden — theme: light — viewport: 700x700 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation.e2e.mjs:46` — label: board-ticket-actions — run by: ticket selection reveals independent session controls without attaching — state: one board tab, ticket 67 expanded, Open buttons disabled, action status asks to open a work pane, focus on Link orchestrator, no terminal — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation.e2e.mjs:105` — label: board-verified-session-actions — run by: verified orchestrator and worker actions open their separate live targets — state: three tabs, worker Claude pane active with live stub terminal and blocked dot, orchestrator pane and board hidden — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation.e2e.mjs:157` — label: board-short-reference-collision — run by: a different full identity under an open short reference blocks a second pane — state: two tabs, board active with ticket 67 expanded, Orchestrator Beta, session-reference-in-use status, Claude pane with terminal hidden — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation.e2e.mjs:197` — label: board-changed-binding-feedback — run by: verified Open stays pending until the waited board read settles and rejects a changed binding — state: one board tab, ticket 67 expanded, session changed action status, no terminal, focus not asserted — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation.e2e.mjs:234` — label: board-read-failure-feedback — run by: a ${unpaired ? "newer unpaired Peek settlement" : "rejected waited board read"} blocks Open (unpaired false) — state: one board tab, ticket 67 expanded, board data unavailable action status, Open visible, no terminal — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation.e2e.mjs:234` — label: board-unpaired-peek-feedback — run by: a ${unpaired ? "newer unpaired Peek settlement" : "rejected waited board read"} blocks Open (unpaired true) — state: one board tab, ticket 67 expanded, board data unavailable action status, Open visible, no terminal — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation.e2e.mjs:265` — label: board-discarded-agent-read — run by: a newer successful poll cannot rescue a discarded deliberate agents read — state: one board tab, ticket 67 expanded, Claude session list unavailable action status, no terminal — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation.e2e.mjs:342` — label: board-overlapping-refresh — run by: a successful overlapping poll still requires a waited board recheck before focus — state: two tabs, board active with ticket 67 expanded and session changed status scrolled into view, Claude pane with terminal hidden — theme: light — viewport: 700x700 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-navigation.e2e.mjs:345` — label: board-overlapping-refresh-dark — run by: a successful overlapping poll still requires a waited board recheck before focus — state: same as line 342 in dark — theme: dark — viewport: 700x700 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-pane.e2e.mjs:42` — label: squad-board — run by: new-tab menu and app shortcut reveal one focused Squad board — state: one board tab, No active tickets, no banner asserted, no art, no terminal — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-pane.e2e.mjs:66` — label: squad-board-phone — run by: new-tab menu and app shortcut reveal one focused Squad board — state: one board tab, ticket 64 expanded, row focused after keyboard reveal, touch emulation on — theme: light — viewport: 390x844 at 100%, coarse pointer — motion: normal — scope: document — group: none
- `test/e2e/board-pane.e2e.mjs:92` — label: board-disconnected — run by: new-tab menu and app shortcut reveal one focused Squad board — state: one board tab, ticket 64 expanded, Disconnected banner, touch emulation off — theme: light — viewport: 390x844 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-pane.e2e.mjs:102` — label: board-partial-retained — run by: new-tab menu and app shortcut reveal one focused Squad board — state: one board tab, ticket 64 expanded, Partial data last known banner, retained roster — theme: light — viewport: 390x844 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-pane.e2e.mjs:109` — label: board-recovered — run by: new-tab menu and app shortcut reveal one focused Squad board — state: one board tab, ticket 64 expanded, banner hidden — theme: light — viewport: 390x844 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-pane.e2e.mjs:382` — label: restored-squad-board — run by: restore keeps the first valid saved board and final keyboard close focuses New Tab — state: saved layout restored to one board tab, no cw route (stubbed cw fails) so no tickets and an unavailable state not asserted, no terminal — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-parity.e2e.mjs:94` — label: board-parity-1920 — run by: native 1920x1080 board capture — state: two tabs (hidden live alpha shell, board active), many tickets of all stages with long labels, client tag operator hold, art drawn, ticket 100 expanded with keyboard focus — theme: light — viewport: 1920x1080 content at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-parity.e2e.mjs:94` — label: board-parity-2560 — run by: native 2560x1440 board capture — state: same as the 1920 variant in dark at 2560 — theme: dark — viewport: 2560x1440 content at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-parity.e2e.mjs:115` — label: board-parity-zoom-1920 — run by: native 1920x1080 board capture — state: same as line 94 after one native zoom in — theme: light — viewport: 1920x1080 content zoomed by one Control+= step — motion: normal — scope: document — group: none
- `test/e2e/board-parity.e2e.mjs:115` — label: board-parity-zoom-2560 — run by: native 2560x1440 board capture — state: same as line 94 after one native zoom in — theme: dark — viewport: 2560x1440 content zoomed by one Control+= step — motion: normal — scope: document — group: none
- `test/e2e/board-parity.e2e.mjs:148` — label: board-parity-split-1920 — run by: native 1920x1080 board capture — state: zoom reset, board reopened and moved into shell tab, one split tab with live terminal, ticket 100 expanded, live terminal contrast depends on the shell prompt — theme: light — viewport: 1920x1080 content at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-parity.e2e.mjs:148` — label: board-parity-split-2560 — run by: native 2560x1440 board capture — state: split board and live terminal, ticket 100 expanded, live terminal contrast depends on the shell prompt — theme: dark — viewport: 2560x1440 content at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-parity.e2e.mjs:174` — label: board-parity-phone-1920 — run by: native 1920x1080 board capture — state: board closed and reopened as own tab, hidden shell tab, ticket 100 disclosure toggled by touch (expected collapsed) — theme: light — viewport: 390x844 at 100%, coarse pointer — motion: normal — scope: document — group: none
- `test/e2e/board-parity.e2e.mjs:174` — label: board-parity-phone-2560 — run by: native 2560x1440 board capture — state: same as the 1920 phone variant in dark — theme: dark — viewport: 390x844 at 100%, coarse pointer — motion: normal — scope: document — group: none
- `test/e2e/board-parity.e2e.mjs:188` — label: board-parity-offline-1920 — run by: native 1920x1080 board capture — state: fresh launch with cached art, one board tab, no shell opened, all tickets collapsed, client tag operator hold — theme: light — viewport: 1920x1080 content at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-parity.e2e.mjs:188` — label: board-parity-offline-2560 — run by: native 2560x1440 board capture — state: fresh launch with cached art, one board tab, all tickets collapsed — theme: dark — viewport: 2560x1440 content at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-poll.e2e.mjs:126` — label: board-gap-loading — run by: rail-only response crossing reveal preserves cached rows as loading — state: one board tab reopened, ticket 67 expanded, Loading last known banner, Open orchestrator disabled, no art, focus not asserted — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-poll.e2e.mjs:131` — label: board-gap-recovery — run by: rail-only response crossing reveal preserves cached rows as loading — state: one board tab, ticket 67 expanded, Open orchestrator enabled, legend status hidden, no art, focus not asserted — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-poll.e2e.mjs:166` — label: board-gap-departure — run by: rail-only response crossing reveal preserves cached rows as loading — state: one board tab, no ticket rows, departure announcement, legend status Completed ticket 67 visible, focus on heading — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-render-lifecycle.e2e.mjs:285` — label: board-gate-replaced-by-ticket — run by: a ticket replacing a selected gate-only row clears the selection — state: one board tab, gate row gone, one collapsed alpha ticket row, provisional roster, keyboard focus ring on pane heading, no selection, no art — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-render-lifecycle.e2e.mjs:290` — label: board-gate-returned — run by: a ticket replacing a selected gate-only row clears the selection — state: one board tab, blocked Client gate row returned and collapsed, no ticket row, focus not asserted, no art — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-render.e2e.mjs:47` — label: board-render-fallback — run by: canvas picks focus the exact row without launching — state: one board tab, ticket 63 expanded and focused after canvas click, fallback art, no terminal — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/board-render.e2e.mjs:112` — label: board-render-light-crowding — run by: a pinned C2 revision keeps other art when one requested form is missing — state: one board tab, five cockpit tickets (four STOP finalize), art with one missing form, rosters collapsed, no selection — theme: light — viewport: default window 1280x800 at 100% — motion: reduced — scope: document — group: none
- `test/e2e/board-render.e2e.mjs:125` — label: board-render-dark-keyboard — run by: a pinned C2 revision keeps other art when one requested form is missing — state: one board tab, five tickets, roster disclosure opened by keyboard, ticket 63 expanded with keyboard focus ring — theme: dark — viewport: default window 1280x800 at 100% — motion: reduced — scope: document — group: none
- `test/e2e/board-render.e2e.mjs:150` — label: board-render-phone-touch — run by: a pinned C2 revision keeps other art when one requested form is missing — state: one board tab, ticket 63 expanded by canvas touch, five tickets, art, no terminal — theme: dark — viewport: 390x844 at 100%, coarse pointer — motion: reduced — scope: document — group: none
- `test/e2e/board-render.e2e.mjs:305` — label: board-render-replay — run by: paint replay phases using the same scene and painter as the live board — state: fresh app, one board tab, no cw route (stubbed cw fails) so no tickets and an unavailable state, canvas replaced by test canvas with replay paint — theme: light — viewport: default window 1280x800 at 100% — motion: reduced — scope: document — group: board-replay-canvas
- `test/e2e/board-render.e2e.mjs:326` — label: board-render-egg-wear — run by: paint replay phases using the same scene and painter as the live board — state: same DOM as line 305, only canvas pixels differ (egg wear) — theme: light — viewport: default window 1280x800 at 100% — motion: reduced — scope: document — group: board-replay-canvas
- `test/e2e/board-render.e2e.mjs:360` — label: board-render-crowded-finalize-left — run by: paint replay phases using the same scene and painter as the live board — state: same DOM as line 305, canvas shows left edge crowding, test canvas has been clicked — theme: light — viewport: default window 1280x800 at 100% — motion: reduced — scope: document — group: board-crowded-canvas
- `test/e2e/board-render.e2e.mjs:360` — label: board-render-crowded-finalize-right — run by: paint replay phases using the same scene and painter as the live board — state: same DOM as line 305, canvas shows right edge crowding, test canvas has been clicked — theme: light — viewport: default window 1280x800 at 100% — motion: reduced — scope: document — group: board-crowded-canvas
- `test/e2e/board-render.e2e.mjs:360` — label: board-render-crowded-finalize-dense — run by: paint replay phases using the same scene and painter as the live board — state: same DOM as line 305, canvas shows dense crowding, test canvas has been clicked — theme: light — viewport: default window 1280x800 at 100% — motion: reduced — scope: document — group: board-crowded-canvas
- `test/e2e/board-render.e2e.mjs:398` — label: board-render-backlog — run by: keyboard backlog inspection exposes the exact waiting count and preserves the Open boundary — state: fake clock, one board tab, pending ticket 68 expanded with keyboard focus ring, Impl waiting tally disclosure opened, no art — theme: light — viewport: default window 1280x800 at 100% — motion: reduced — scope: document — group: none
- `test/e2e/board-size.e2e.mjs:70` — label: board-size-large — run by: the board canvas fills the pane, repaints on resize and still picks — state: one board tab, one cockpit ticket 63 running and collapsed, canvas fallback art (index 503), no selection, no terminal — theme: light — viewport: default window 1280x800 at 100% — motion: normal — scope: document — group: none
- `test/e2e/boot.e2e.mjs:36` — label: main — run by: main window has no serious accessibility violations — state: settled boot, no tabs, tree root expanded with leaf rows alpha and beta, rail and drawer closed, no dialog, no focus — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/boot.e2e.mjs:44` — label: config-editor — run by: config editor opens, is accessible, and Esc returns focus to the gear — state: Launchers modal, items General and Shell, Shell (default) selected and focused, clean, one launcher so Remove and Move disabled, validation not awaited, no tabs behind — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/chrome.e2e.mjs:135` — label: window-controls — run by: window controls are named buttons in the top row, sized, not draggable, with a focus ring — state: menu bar at rest, not maximized (button named Maximize), focus moved away by clicking #treelist, no hover on the bar, no tabs — theme: light — viewport: default window 1280x800 zoom 100% (restored by beforeEach) — motion: normal — scope: #desktopmenubar — group: menu-bar-at-rest
- `test/e2e/config-editor-actions.e2e.mjs:125` — label: config-editor — run by: Esc with unsaved changes asks to discard; Keep editing keeps them; Discard closes — state: "Discard changes?" dialog over the dirty editor (Shell name "Changed"), focus on Keep editing — theme: light — viewport: window set to 1280x800 by reset, zoom 100% — motion: normal — scope: dialog.ce-ask[open] — group: none
- `test/e2e/config-editor-actions.e2e.mjs:162` — label: config-editor — run by: at 600 px the list and the form stack, with a Back button — state: stacked list view only, General, Shell (default, selected), Alternate, Login, clean, form hidden, validation not awaited — theme: light — viewport: window 600x800 zoom 100% — motion: normal — scope: dialog[open] — group: none
- `test/e2e/config-editor-actions.e2e.mjs:168` — label: config-editor — run by: at 600 px the list and the form stack, with a Back button — state: stacked detail view of Alternate with Back button, Name, Program sh, Arguments "-c true", Will run, Advanced collapsed, list hidden, clean — theme: light — viewport: window 600x800 zoom 100% — motion: normal — scope: dialog[open] — group: none
- `test/e2e/config-editor-actions.e2e.mjs:196` — label: config-editor — run by: server commands use the same editor with a project directory and no login shell — state: Server commands modal, new Development server item selected with arguments "dev --port 3000", Dev item has a bad project directory "sub/dir", problems in footer, dirty, Save disabled, Servers drawer open behind — theme: light — viewport: window set to 1280x800 by reset, zoom 100% — motion: normal — scope: dialog[open] — group: none
- `test/e2e/config-editor.e2e.mjs:78` — label: config-editor — run by: the gear opens the list with the default starred and focus on the selected item — state: Launchers modal, General, Shell (default, selected, focused), Alternate, Login, clean, validated, Save disabled — theme: light — viewport: window set to 1280x800 by reset, zoom 100% — motion: normal — scope: dialog[open] — group: none
- `test/e2e/config-editor.e2e.mjs:114` — label: config-editor — run by: a long argument string updates Will run at once; Revert restores the saved arguments — state: Alternate selected, renamed "Alternate shell", long quoted Arguments string and long Will run line, dirty marker, focus in Arguments, validation of last edit not awaited — theme: light — viewport: window set to 1280x800 by reset, zoom 100% — motion: normal — scope: dialog[open] — group: none
- `test/e2e/config-editor.e2e.mjs:162` — label: config-editor — run by: unfinished argument quotes show a field error and block Save — state: Alternate selected, Arguments invalid with "Close the double quote" error, dirty, Save disabled, focus in Arguments — theme: light — viewport: window set to 1280x800 by reset, zoom 100% — motion: normal — scope: dialog[open] — group: none
- `test/e2e/config-editor.e2e.mjs:192` — label: config-editor — run by: an empty program is an error under the field, counted in the footer, and blocks Save — state: Alternate selected, Program empty and invalid, empty Will run hint, list item flagged Problem, footer "1 problem", dirty, Save disabled, focus in Program — theme: light — viewport: window set to 1280x800 by reset, zoom 100% — motion: normal — scope: dialog[open] — group: none
- `test/e2e/config-editor.e2e.mjs:227` — label: config-editor — run by: Advanced holds the ID and environment variables; Save writes the file and the tree menu shows it — state: Alternate selected and renamed, Advanced open with ID and one variable row FOO, dirty, focus in variable value — theme: light — viewport: window set to 1280x800 by reset, zoom 100% — motion: normal — scope: dialog[open] — group: none
- `test/e2e/config-schema.e2e.mjs:52` — label: General, Advanced collapsed — run by: Advanced settings come from the schema: collapsed, saved as numbers, cleared to the default, validated — state: Launchers modal on General, Advanced collapsed and scrolled into view, no env markers, clean, validation not awaited, no tabs behind — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/config-schema.e2e.mjs:67` — label: General, Advanced open — run by: Advanced settings come from the schema: collapsed, saved as numbers, cleared to the default, validated — state: General, Advanced open by keyboard with empty interval and tick showing placeholders, focus on the Advanced summary, scrolled to tick, clean — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/config-schema.e2e.mjs:76` — label: General, Advanced invalid — run by: Advanced settings come from the schema: collapsed, saved as numbers, cleared to the default, validated — state: General, Advanced open, interval "2" invalid with range error and focused, dirty, Save disabled — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/config-schema.e2e.mjs:164` — label: env marker detail (focus) — run by: a setting an environment variable overrides has a keyboard-reachable marker with the detail — state: General, Advanced open, two env markers (art server URL and poll interval), interval marker keyboard-focused with tooltip shown, clean — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/config-schema.e2e.mjs:179` — label: env marker detail (hover) — run by: a setting an environment variable overrides has a keyboard-reachable marker with the detail — state: same editor, focus tabbed past the marker to the next control, interval marker hovered with tooltip shown — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/config-schema.e2e.mjs:192` — label: env marker detail (phone, dark) — run by: a setting an environment variable overrides has a keyboard-reachable marker with the detail — state: stacked General form, Advanced open, interval marker focused with tooltip shown, two env markers, clean — theme: dark — viewport: 390x844 via setViewportSize, zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/mac-titlebar.e2e.mjs:47` — label: mac-title-row — run by: macOS: tabs and sidebar sit below an empty drag row — state: faked Mac, empty drag row with no drawn menu or window buttons, one alpha shell tab with live terminal — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/notes-safety.e2e.mjs:52` — label: note-file-gone — run by: a deleted file keeps the text and can be saved again — state: first test after reset and reload; one tab in one group holding one focused note pane; keyboard focus in the textarea (blur then focus); status "Not saved: the file is gone from <path>." with one "Save it again" button; Copy all, pane actions and close note buttons; empty "copied" status; tree root and alpha rows with 0 terminals; no dialog; no terminal — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/notes.e2e.mjs:58` — label: note — run by: new note from the + menu: focused, saved as markdown, copied whole, back after a reload — state: first test; one tab with one focused note pane; focus in the textarea; text "# Title\nalpha"; status "Saved to <path>" with no action buttons; + menu closed; no terminal and no terminal counts above 0 — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/notes.e2e.mjs:89` — label: note-conflict — run by: a file changed elsewhere is not overwritten until asked — state: after reset; one note tab; focus in the textarea; status "Not saved: the file was changed elsewhere." with "Keep mine" and "Load file" buttons; the shell session from the earlier Ctrl+Shift+N test still runs in tmux with no tab, so tree root and alpha rows show terminal count 1; no terminal in the page — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/notes.e2e.mjs:110` — label: note-close-question — run by: when saving fails, closing asks and Keep note keeps the text — state: modal dialog "Close without saving?" open with "Keep note" focused (primary) and "Discard text" (danger); behind it one note tab, status "Could not save: <error>" with "Try again" button; tree counts 1 from the earlier shell session; no terminal in the page — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/notes.e2e.mjs:124` — label: note-setting — run by: the notes folder is a General setting, applied to the next note — state: config editor dialog (dialog.ce) open on the General page with "General" option selected; "Scratch notes folder" filled "pad" and focused; "Unsaved changes" mark shown and Save enabled; behind it no tabs (empty-pane message), tree counts 1; no terminal — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/open-file.e2e.mjs:26` — label: open-file — run by: open a workspace file by path — state: modal "Open file" dialog with empty File path input focused, hint, Cancel and Open buttons, error hidden; behind it one alpha shell tab with a live terminal; tree counts 1 — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/open-file.e2e.mjs:38` — label: open-file-missing — run by: open a workspace file by path — state: same dialog reopened from the + menu; input "missing.md" focused with aria-invalid; role=alert "File not found. Check the path and try again."; Open button re-enabled; behind it one shell tab with a live terminal — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/open-file.e2e.mjs:48` — label: preview-source — run by: open a workspace file by path — state: no dialog; two tabs (shell and preview), preview tab active; source <pre> region shown and iframe hidden; mode button now "Show rendered" and keyboard focus on it (pressed with Enter); shell terminal exists but is in the hidden tab — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/open-file.e2e.mjs:60` — label: open-file-phone — run by: open a workspace file by path — state: "Open file" dialog opened from the + menu with input "alpha/test.md" focused, no error; behind it two tabs with the report preview active in rendered view; stacked narrow layout (max-width 700 rules, keys bar shown, tree still expanded); shell terminal hidden — theme: light — viewport: 390x844 via setViewportSize — motion: normal — scope: document — group: none
- `test/e2e/pane-menu.e2e.mjs:78` — label: pane-menu — run by: the pane actions button opens the menu by keyboard, arrows move, Esc closes and returns focus — state: one tab split row, second pane focused, pane menu open by keyboard with title, Move to new tab enabled, Swap with section with one entry, focus on first menuitem, live terminals behind — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: #menu — group: none
- `test/e2e/pane-menu.e2e.mjs:159` — label: tab-menu — run by: the tab menu reorders a tab inside its group by right-click and returns focus to the tab — state: three tabs in one group, third active before the right-click, tab menu open on the first tab by right-click, Move left disabled, Move right enabled and focused, Rename entry, no section headers — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: #menu — group: none
- `test/e2e/preview.e2e.mjs:29` — label: preview — run by: a markdown file renders in the preview and the page passes the accessibility scan — state: fresh launch; one tab with one rendered preview pane (heading and bold text in the iframe); Source, pane actions and close preview buttons; no note; no dialog; focus expected on the iframe (inferred from focusBody, not asserted); no terminal; tree counts 0 — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/resume.e2e.mjs:127` — label: ended-panes — run by: terminals that ended with tmux come back resumable, and a Claude terminal resumes its conversation — state: after tmux kill-server and page reload; two tabs in two expanded groups (ws-a, ws-b); Claude tab active via Ctrl+<n> with banner button "This Claude session ended with its terminal (a restart?). Resume the conversation."; shell pane banner is in the hidden tab; xterm mounted but not connected; focus expected in that terminal textarea (inferred); no dialog or menu — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/server-availability.e2e.mjs:37` — label: server-availability — run by: server command availability uses its configured project directory — state: fresh launch; Servers drawer open with focus on its summary; Start server select closed, holding an enabled "Relative server" and a disabled "Missing server (unavailable)"; message "Choose Start server to run a configured command. Collapsing keeps commands running."; no server tabs; no work tabs; no terminal — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/servers-reattach.e2e.mjs:67` — label: servers-running-picker — run by: running servers reattach after a restart, and starting a running server shows it — state: after a reload then "Close server view"; Servers drawer open with no server tabs or views; Start server select focused and closed with option "Server one (running: show it)"; server message empty and hidden (inferred); no terminal in scope — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: #servers — group: none
- `test/e2e/split-divider.e2e.mjs:31` — label: split-divider-row-created — run by: row divider exposes and updates its percentage — state: one tab split row at 50, second pane focused with terminal focus, pointer resting over a split button (hover), input modality pointer, two live terminals (contrast depends on shell prompt), sidebar — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:31` — label: split-divider-col-created — run by: col divider exposes and updates its percentage — state: one tab split col at 50, second pane focused with terminal focus, pointer resting over a split button (hover), input modality pointer, two live terminals (contrast depends on shell prompt), sidebar — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:43` — label: split-divider-row-focused — run by: row divider exposes and updates its percentage — state: row split at 50, separator keyboard-focused by Shift+Tab, second pane keeps focused class, pointer still over a split button (hover), two live terminals, sidebar — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:43` — label: split-divider-col-focused — run by: col divider exposes and updates its percentage — state: col split at 50, separator keyboard-focused by Shift+Tab, second pane keeps focused class, pointer still over a split button (hover), two live terminals, sidebar — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:133` — label: split-divider-row-resized — run by: row divider exposes and updates its percentage — state: row split at about 62 after mouse and touch drags and two arrow presses, separator keyboard-focused, second pane focused class, pointer off the divider, touch emulation switched off, two live terminals (contrast depends on shell prompt), sidebar — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:133` — label: split-divider-col-resized — run by: col divider exposes and updates its percentage — state: col split at about 62 after mouse and touch drags and two arrow presses, separator keyboard-focused, second pane focused class, pointer off the divider, touch emulation switched off, two live terminals (contrast depends on shell prompt), sidebar — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:137` — label: split-divider-row-dark-focused — run by: row divider exposes and updates its percentage — state: same as row resized with separator focused, scheme switched to dark, two live terminals (contrast depends on shell prompt) — theme: dark — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:137` — label: split-divider-col-dark-focused — run by: col divider exposes and updates its percentage — state: same as col resized with separator focused, scheme switched to dark, two live terminals (contrast depends on shell prompt) — theme: dark — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:154` — label: split-divider-row-restored — run by: row divider exposes and updates its percentage — state: after page reload, row split at the saved ratio, second pane focused with terminal focus restored, separator not focused, no input since reload, two reattached terminals whose drawing is not awaited (contrast depends on shell prompt), sidebar — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:154` — label: split-divider-col-restored — run by: col divider exposes and updates its percentage — state: after page reload, col split at the saved ratio, second pane focused with terminal focus restored, separator not focused, no input since reload, two reattached terminals whose drawing is not awaited (contrast depends on shell prompt), sidebar — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:157` — label: split-divider-row-restored-dark — run by: row divider exposes and updates its percentage — state: same as row restored with scheme switched to dark, two live terminals (contrast depends on shell prompt) — theme: dark — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:157` — label: split-divider-col-restored-dark — run by: col divider exposes and updates its percentage — state: same as col restored with scheme switched to dark, two live terminals (contrast depends on shell prompt) — theme: dark — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:187` — label: split-divider-row-narrow — run by: row divider exposes and updates its percentage — state: row split after reload, separator focused by script, narrow responsive layout with sidebar stacked above and terminal key bar shown, two live terminals (contrast depends on shell prompt) — theme: light — viewport: 680x720 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:187` — label: split-divider-col-narrow — run by: col divider exposes and updates its percentage — state: col split after reload, separator focused by script, narrow responsive layout with sidebar stacked above and terminal key bar shown, two live terminals (contrast depends on shell prompt) — theme: light — viewport: 680x720 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:190` — label: split-divider-row-narrow-dark — run by: row divider exposes and updates its percentage — state: same as row narrow with scheme switched to dark, two live terminals (contrast depends on shell prompt) — theme: dark — viewport: 680x720 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/split-divider.e2e.mjs:190` — label: split-divider-col-narrow-dark — run by: col divider exposes and updates its percentage — state: same as col narrow with scheme switched to dark, two live terminals (contrast depends on shell prompt) — theme: dark — viewport: 680x720 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/status-colours.e2e.mjs:81` — label: rail — run by: light: the rail with queue states has no accessibility violations — state: tree collapsed (open workspace button shown); Cockpit details open with cw fixture client headers, lamps, tags, why lines and ticket rows; #cockpit scrolled to list offset plus 600; focus on the Cockpit summary (inferred); no tabs; Servers closed; no terminal — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/status-colours.e2e.mjs:81` — label: rail — run by: dark: the rail with queue states has no accessibility violations — state: identical to the light variant after emulateMedia dark, same rows, scroll and focus — theme: dark — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/tab-close.e2e.mjs:82` — label: tab-close-warning — run by: closing a tab with a running process warns first — state: one tab one pane, modal confirm dialog open with heading, text, Keep tab focused and Close tab danger button, opened by Ctrl+Shift+W, live terminal running sleep behind it, sidebar — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/tab-session.e2e.mjs:44` — label: tab-rename — run by: a tab is renamed from its menu, by double-click and with F2, and keeps the name — state: one tab one pane, menu closed, Tab name textbox focused with text selected in place of the tab button, live terminal (contrast depends on shell prompt), sidebar — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/tabs.e2e.mjs:89` — label: tabs-overflowing — run by: overflowing tabs: arrows, wheel, Ctrl+1 / Ctrl+9 and middle-click — state: twelve tabs in three unfolded groups, last tab active and scrolled out of view, strip at start, left arrow disabled and right enabled, live terminal in the active pane, pointer left over the tree from opening shells, sidebar — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/template-arguments.e2e.mjs:76` — label: launch-input — run by: typing a value launches with it kept in one argv argument — state: first test, fresh launch; modal "Launch Client Tool" dialog with one "Client" field filled "acme client; $(touch nope)", focused, with datalist; hint about cw suggestions; Cancel and Launch buttons; no tabs behind; no terminal — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: dialog[open] — group: none
- `test/e2e/terminal-exit.e2e.mjs:110` — label: server-exited — run by: an exited server offers a keyboard-operable relaunch in the same session — state: no work tabs with empty placeholder shown, Servers drawer open with start select, config button and one server tab selected, server pane with exited banner button focused by keyboard, terminal in the pane, server tab status text timing not awaited, Cockpit collapsed — theme: light — viewport: default window 1280x800 zoom 1 — motion: normal — scope: document — group: none
- `test/e2e/theme.e2e.mjs:111` — label: theme-dark-forced — run by: dark overrides a light system, light overrides a dark system, and system follows it — state: appearance.theme dark (data-theme set) with light emulated, two tabs (alpha shell active with live terminal, notes.md preview in background), no dialog — theme: dark — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/theme.e2e.mjs:127` — label: theme-light-forced — run by: dark overrides a light system, light overrides a dark system, and system follows it — state: fresh launch, appearance.theme light (data-theme set) with dark emulated, one alpha shell tab with live terminal, no dialog — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: document — group: none
- `test/e2e/theme.e2e.mjs:172` — label: theme-field — run by: choosing a theme in the editor re-themes the page, the terminal, the board and the preview at once — state: Launchers modal on General, Theme select changed to Dark but unsaved so page still light, dirty, Save enabled, Theme field scrolled into view, shell, preview and Squad board tabs behind — theme: light — viewport: default window 1280x800 zoom 100% — motion: normal — scope: dialog[open] — group: none

## Duplicate axe scans

Each group is one state scanned more than once. `keep` is the scan that stays; the others may be collapsed by X4.

### board-replay-canvas

Files: `board-render.e2e.mjs`

State: one board tab with no tickets and the unavailable state, replay canvas in place, light, reduced motion, 1280x800
- keep — `test/e2e/board-render.e2e.mjs:305` (label "board-render-replay", light, scope document)
- duplicate — `test/e2e/board-render.e2e.mjs:326` (label "board-render-egg-wear", light, scope document)

Only the pixels of an `aria-hidden` canvas change between the two, and axe does not read those. The pixel assertions around each scan stay.

### board-crowded-canvas

Files: `board-render.e2e.mjs`

State: the same board after the canvas has been clicked, light, reduced motion, 1280x800
- keep — `test/e2e/board-render.e2e.mjs:360` (label "board-render-crowded-finalize-left", light, scope document)
- duplicate — `test/e2e/board-render.e2e.mjs:360` (label "board-render-crowded-finalize-right", light, scope document)
- duplicate — `test/e2e/board-render.e2e.mjs:360` (label "board-render-crowded-finalize-dense", light, scope document)

One call site in a loop over three canvas layouts with the same elements and focus. It is separate from `board-replay-canvas` because the click probably moves focus to the board body.

### menu-bar-at-rest

Files: `a11y-kit.mjs`, `chrome.e2e.mjs`

State: desktop window at rest with no tabs, menu bar neither hovered, focused nor maximized, light, 1280x800
- keep — `test/e2e/a11y-kit.mjs:121` (label "main", light, scope document)
- duplicate — `test/e2e/chrome.e2e.mjs:135` (label "window-controls", light, scope #desktopmenubar)

The full-document scan covers the menu bar in the same state, so the narrower `#desktopmenubar` scan is the duplicate. The dark variant of the kept call site is not in the group.

### Near-duplicates deliberately kept

These look alike but differ in the state key, or the source does not prove them equal. X4 must not collapse them on the strength of this document.
- `boot:36` and `a11y-kit:121` (light): the kit's tree also has a collapsed expandable row.
- `boot:44` and `a11y-kit:188` (light): the same dialog, but the kit has five tabs and terminals behind it. `config-editor:78` has three launchers.
- `appearance:75`, `config-schema:52`, `theme:172` and `notes:124`: the General form with different fields filled, dirty state and scroll position.
- `config-editor:162` and `:192`: different fields in error.
- `config-schema:164` and `:179`: the marker detail opened by focus, then by hover.
- `board-navigation:234`, two labels: a failed read shows the "Disconnected" banner, an unpaired one the partial state; which text is up depends on timing.
- `board-navigation:197` and `:265`: the second shows source status text and the "Link orchestrator" button.
- `board-navigation:342` and `board-navigation-kit:313`: Open by click and by keyboard.
- `board-navigation:46` and `board-navigation-kit:241`: focus on "Link orchestrator" in the first and on the row in the second, with a different action status.
- `board-list:316` and `:349`: different banner text, and focus after a reopen.
- `board-size:70`, `board-live-art:324` and `board-render:47`: `board-render:47` has the ticket expanded and focused. The other two look alike, but `board-live-art:324` follows a stage change, and the source does not prove its announcements and status text equal.
- `board-live-art:270` and `:281`: the second follows a reopen, with the live region and focus not settled.
- `board-pane:66` and `:109`: before a disconnect with touch emulation on and the row focused, and after recovery.
- `board-kit:379` and `:398`: scroll kept, and focus moved to a successor.
- `board-connection:284` and `board-manual-link:50`: the rail drawer open with one tab, and two tabs with an ended shell in the hidden one.
- `board-render:305` and `:326` against `:360`: focus after the canvas click.
- `split-divider:43` and `:133`: ratio 50 with a hovered split button, and about 62 without. `split-divider:31` and `:154`: hover and pointer input, and a fresh reload.
- `notes:58`, `notes:89` and `notes-safety:52`: saved, conflict and file-gone notes with different buttons.
- `open-file:26` and `:38`: the dialog empty, and with an error.
- `server-availability:37` and `servers-reattach:67`: a disabled missing command, and a running server, in the picker.
- `theme:127` and `mac-titlebar:47`: only the second has the macOS drag row.

Names are shortened here: `boot:36` is `test/e2e/boot.e2e.mjs:36`, and a name ending in `-kit` is the `.mjs` file of that name in `test/e2e/`.

## Machine-dependent results

Results that can change with the machine and not with the code. None of these affects a verdict.
- `test/appearance.test.mjs:100` "the config validator explains a bad appearance and accepts good ones, boundaries included" needs `~/workspace` to exist, because `config-editor.mjs:130` reports a missing root as a problem.
- **Scans with a live terminal on the page.** Their contrast result depends on the colours of the shell prompt:
  - `test/e2e/board-parity.e2e.mjs:148` at 1920x1080 and 2560x1440
  - every scan in `test/e2e/split-divider.e2e.mjs`, row and column
  - `test/e2e/tab-session.e2e.mjs:44`
  - the same risk applies to any other scan whose state above names a live terminal
- `test/e2e/template-arguments.e2e.mjs:50` waits for the window to be 1280 px wide again ("the default window width") and times out where the window manager does not restore it, as in a container. Tracked in #28.
- These need a non-loopback IPv4 address: the outward-address title in `test/e2e/debug-switch.e2e.mjs` (which skips without one), the LAN test in `test/e2e/board-live-art.e2e.mjs` and the phone test in `test/e2e/board-pane.e2e.mjs`.
- Skipped without tmux: `test/launcher.integration.test.mjs` and `test/terminals-resume.integration.test.mjs`. `test/launcher-terminal.integration.test.mjs` has no such guard.
- `test/cli-launcher.test.mjs` has Linux-only and macOS-only tests, so no single machine runs all of them.

## Files that are not test files

These carry no verdict. X4 and later moves must keep them reachable from the files that import them.

### Unit support

- `test/board-art-fixtures.mjs`: art pack and Home fixtures
- `test/board-browser-art-fixtures.mjs`: browser art test doubles
- `test/board-fixtures.mjs`: board data builders
- `test/board-scheduler-fixtures.mjs`: fake scheduler for the board
- `test/cw-captures.mjs`: loads the captured cw output
- `test/cw-link-fixtures.mjs`: session-link inputs
- `test/http-fixtures.mjs`: raw HTTP requests without URL normalization
- `test/launcher-fixture.mjs`: a package root and a fake Electron.app for the installer tests
- `test/schema-helpers.mjs`: narrows schema fields for tests
- `test/smoke.mjs`: a manual script against a running server, selected by neither test glob. Only its token and Origin checks are covered by `test/launcher.integration.test.mjs`; that file does not cover `/api/agents`, the vendored xterm.js route or attach, resize and Ctrl+Z detach with `kind=claude`
- `test/fixtures/`: captured external output and files, with their README. Captures are not to be tidied

### Replay

- `test/replay/board-frames.mjs`: replay frames shared by scene and render tests
- `test/replay/board-moments.mjs`: the deterministic replay command, run by `test/board-moments-replay.test.mjs` and by hand (README)
- `test/replay/board-render-art.mjs`: synthetic art pack for render tests
- `test/replay/transitions_demo.json`: authored replay polls, not a cw capture

### E2E support

`test/cw-session-links.test.mjs` is a unit test that imports `display.mjs`, `flows.mjs` and `temp-home.mjs` from here.
- `test/e2e/a11y-kit.mjs`: declares the accessibility sweep's tests for both scheme files
- `test/e2e/ax-tree.mjs`: reads Chromium's accessibility tree
- `test/e2e/axe.mjs`: the axe gate; the only caller of `axe.run`
- `test/e2e/axe-allowlist.json`: accepted violations, empty at the audited commit; may only shrink
- `test/e2e/board-kit.mjs`: board route and lifetime probes, with scans of its own
- `test/e2e/board-measure.mjs`: a manual resource measurement, run by name and outside the gate. It declares tests, but the e2e glob does not select it, so it has no gate verdict
- `test/e2e/board-navigation-kit.mjs`: board navigation exercises, with scans of its own
- `test/e2e/board-parity-kit.mjs`: fixtures and instrumentation for native board captures
- `test/e2e/config-editor-kit.mjs`: config editor launch, files and locators
- `test/e2e/display.mjs`: Xvfb, window manager and process helpers
- `test/e2e/flows.mjs`: waiting and opening a shell tab
- `test/e2e/harness.mjs`: launches the isolated Electron app
- `test/e2e/note-flows.mjs`: scratch note steps
- `test/e2e/pane-kit.mjs`: pane helpers
- `test/e2e/preview-kit.mjs`: preview helpers
- `test/e2e/temp-home.mjs`: temporary home, configs and stub programs
- `test/e2e/terminal-byte-viewer.mjs`: shows terminal input byte for byte
- `test/e2e/terminal-cells-kit.mjs`: terminal cell positions and a stub for opening URLs
- `test/e2e/terminal-keys.mjs`: terminal focus and key helpers
- `test/e2e/terminal-rows.mjs`: terminal readiness and last-row measurement
- `test/e2e/x-input.mjs`: real X11 mouse input

## X4 outcome

Applied by #121. The rows and line numbers above are left as audited: they describe `0135ae99`.

### Verdicts

- **keep (163 files):** no change; none was deleted or renamed.
- **split `test/preflight.test.mjs`:** already applied by X3 (`61945ce`).
- **split `test/e2e/a11y.e2e.mjs` and `a11y-dark.e2e.mjs`:** `5eba02e`. The title is now in `test/external/colour-scheme.external.mjs`.
- **split `test/e2e/debug-switch.e2e.mjs`:** `fabec17`. Both titles are now in `test/external/debug-switch.external.mjs`; the address test first checks that loopback answers.
- **dup `board-replay-canvas` and `board-crowded-canvas`:** `a4310ab`.
- **dup `menu-bar-at-rest`:** `35c7f45`.
- **delete, divide:** none.
- **Near-duplicates (operator point 5) and weak or misnamed tests (point 4):** unchanged.

**Dark-mode assertion:** the sweep's `before` in `test/e2e/a11y-kit.mjs` asserts that the scheme it names is applied, in both schemes.

### Drift since the audit

- The preflight demote was already applied.
- The loopback switch the audit cites at `main.mjs:42` is now at `main.mjs:43`.
- The suite grew from 167 files (103 unit, 64 e2e) to 180 (110 unit, 70 e2e). The new files have no verdict and are all treated as **keep**:
  - unit: `e2e-budget`, `external-tier`, `keybindings-config`, `keybindings`, `server-upgrade.integration`, `shortcut-ids`, `tmux-list`;
  - e2e: `config-editor-errors`, `config-editor-keybindings`, `display`, `missing-tools`, `rebind`, `theme-surfaces`.
- New titles inside audited keep files (`config-editor-state`, `main-actions`, `package`, `shortcuts`, `config-editor-exit`, `terminal-renderer`) are kept too.
- `test/launchers-api-stub.mjs` is a new support file.
- New axe scans were not assessed for duplication and are unchanged: `config-editor-errors.e2e.mjs`, `config-editor-keybindings.e2e.mjs`, `missing-tools.e2e.mjs` (three), and the narrowed scope of one scan in `config-editor-actions.e2e.mjs`.

### Counts and time

Measured in one gate container, before at `2f5db46` and after at `35c7f45`. Load is the 1-minute average.

- **Unit, before and after:** 1124 tests, 1120 pass, 0 fail, 4 skipped.
- **E2E:** 293 before, 289 after; all pass, none skipped.
- **External:** 1 before, 5 after; all pass.
- **X2 total, recorded:** 2,009,063 ms.
- **X2 total, before:** 1,914,035 ms (load 8.5 at start, peak sample 30.4).
- **X2 total, after:** 1,956,702 ms (load 4.2 at start, peak sample 22.9).
- An earlier "before" run took 2,061,010 ms (load 21.7 at start, peak sample 54.5). It was repeated because the run left an untracked pnpm store in the worktree.

**Budget:** lowered to 1,956,702 ms, because the after total is below the recorded one. The difference is run-to-run variance more than X4: the unchanged tree measured 1,914,035 ms in the same container.

### Axe scans

The run-time list of scans (file, label, scope, scheme, motion, pointer, size) went from 165 to 161. Four scans left and none was added:

- `chrome.e2e.mjs`: `window-controls`
- `board-render.e2e.mjs`: `board-render-egg-wear`
- `board-render.e2e.mjs`: `board-render-crowded-finalize-right`
- `board-render.e2e.mjs`: `board-render-crowded-finalize-dense`
