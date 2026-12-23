# RFC 0002 — Rebindable shortcuts, light-theme correctness and a faster, honest test suite

## Summary

Three bounded pieces of work, one sprint. Make keyboard shortcuts rebindable from the config editor. Fix the light-theme terminal frame and make light-theme regressions fail the gate. Audit the tests, demote the ones that exercise code we do not own into a weekly tier, and cut the merge gate until it fits an Actions job again.

The config editor is now schema-driven for its General group, including `appearance.theme`. Shortcuts are the one settings surface still hard-coded. The test work is driven by cost: the gate takes about thirty minutes on a quiet desktop and the Actions job times out at twenty.

## Motivation

Issue #44 asked for rebindable shortcuts and a schema-driven editor. The editor half shipped in #106. The remainder is real work: `SHORTCUTS` in `public/lib/shortcuts.js` is the single registry behind the native menu, both dispatch paths, the terminal pass-through and the Help text, and none of it reads config. Sixteen entries are `scope: "main"` and are read by Electron main at startup.

Issue #107 is a visible light-theme defect, a thick black frame around the xterm area. Nothing asserts on light-theme appearance, so it shipped unnoticed.

The suite has 100 unit files and 63 e2e files. The e2e suite runs serially, has 131 call sites that launch a real Electron app, and about 40 of its files reference an axe scan. Some tests pin our assumption about an external system, for example tmux 3.4 having no n-ary operand form. Others test the external system itself, for example that the DevTools Protocol refuses other addresses. The first kind is a sensor and stays. The second kind costs minutes on every merge and is a flake surface (#45), with no line of ours involved.

CI has produced almost no signal for six weeks. Of the last 100 CI runs 95 failed and 3 passed, the last pass on 2026-11-09. Runs since mid-November lasted under five minutes, and the latest report that the job was not started because of an account billing block. The e2e suite alone now takes about thirty minutes on a quiet desktop, past the workflow's `timeout-minutes: 20`, so restoring billing would not by itself restore a passing gate. Restoring billing is a human action on the account; making the gate fit the job is this sprint's work.

## Design

### Epic I — Rebindable shortcuts

Resolve every shortcut's effective binding from `SHORTCUTS` plus a `keybindings` config block. Put the rules (protected terminal keys, duplicate keys, unknown ids) in one pure shared module, generate the schema's id list from the registry and pin the two together with a test. Page-side shortcuts apply live on save. Main-scope shortcuts are read by Electron main at startup and apply after a restart, which the editor says on those rows. The editor gets a key-capture table as a named custom editor, fully operable by keyboard.

### Epic II — Light-theme correctness

Fix the black frame around the terminal in the light theme and make light-theme appearance a tested contract: assertions on the terminal, the board canvas and pane surfaces in both themes, so a frame or surface regression fails the gate instead of shipping.

### Epic III — A faster, honest test suite

Measure first: a per-file timing report and a time budget that may only shrink, like the size budget. Audit every test file against one rule: keep a test that pins our assumption at a boundary, demote a test of the external system itself, split a test that mixes both. Build a separate external tier that is not part of the merge gate and runs weekly as a GitHub Actions scheduled job. Then do less work per merge: carry out the audit, collapse duplicate axe scans of the same state, run e2e files in parallel inside one runner with isolated resources, resolve the flaky tabs test, and finish by making the gate fit the Actions job with margin.

## Phasing

Two delivery sprints. Sprint 1 is waves 0 and 1, sprint 2 is waves 2 and 3. Start independent wave 0 work together and release each dependency only after its owning PR merges.
- Wave 0: K1 shared rules, T1 the frame fix, X1 the audit, X2 timing and budget.
- Wave 1: K2 schema and server, K3 page dispatch, T2 light-theme assertions, X3 the external tier.
- Wave 2: K4 main process, K5 editor, X4 execute the audit, X5 parallel e2e, X6 weekly job, X7 the flaky tabs test.
- Wave 3: X8 fit the gate to the Actions job.

## Resolved decisions

Binding until contradicted by code at ticket hardening. Product direction changes require operator review.
- **D-1 — Audit rule.** Keep a test that pins our assumption at a boundary we do not own, because it fails when the boundary changes. Demote a test that can pass or fail with no line of ours involved. Split a test that mixes both. When unsure, keep and note why.
- **D-2 — External tier.** Demoted tests live in a separate tier that is not part of the merge gate. It runs weekly as a GitHub Actions scheduled job with manual dispatch, and a failure opens or updates one issue. It is a GitHub job until it is shown to be impossible, because speed and Actions minutes are the point.
- **D-3 — Speed is measured and ratcheted.** The gate prints per-file e2e timings and records an e2e time budget that may only shrink. A run is judged only at the concurrency its budget entry was measured at; any other run prints its total and is not judged. Over budget is report-only for now, by operator decision on #122: it warns and passes, and it was kept report-only in #125. Sharding across runners does not reduce billable minutes. Real savings come from doing less work and from parallelism inside one runner, so those are the levers.
- **D-4 — Rebinding scope.** All shortcuts are rebindable. Page-side shortcuts apply live on save. Main-scope shortcuts apply after a restart, and the editor marks those rows. The one new page-to-main message is "capture active", sent while the editor's capture control records so main-scope shortcuts are not intercepted; it resets on capture end, blur, dialog close, navigation and renderer crash. The native menu is not rebuilt live.
- **D-5 — Invalid overrides.** A save with an invalid keybinding is refused with a problem naming the shortcut. A hand-edited file with an invalid value warns and falls back to the default so the app still boots. A binding may not shadow a protected terminal key or share a key with another shortcut.
- **D-6 — Schema shape.** `keybindings` maps a shortcut id to an object with optional `linux` and `mac` strings, or to null to unbind. The id list is generated from `SHORTCUTS` and a test fails if they drift. Custom editor, not the generic renderer, registered in `CUSTOM_EDITORS`.
- **D-7 — Interface gate.** Every `public/` change follows AGENTS.md and the ui-change skill. Tokens only for raw values, files at most 400 lines, no suppression comments, light and dark axe on each new state, keyboard operation and visible focus, screenshots read, and `scripts/ci-local.sh` passing.
- **D-8 — Billing is a human gate.** Restoring Actions billing is an operator action on the account. Tickets whose proof needs a live Actions run record that run as an operator step on the ticket. No ticket is blocked on it and nothing is merged on the strength of it. The local gate stays the source of truth until then.
- **D-9 — Cut from scope.** Fixing the billing block itself. Replacing axe or removing accessibility scans: only duplicate scans of the same state are collapsed. New product features beyond rebinding. Changes to cw. Tests that pin a contract with our own code stay as they are.

## Tickets

### K1 — Shared keybinding rules and generated id list

- **Epic:** I
- **Wave:** 0
- **Sprint:** 1
- **Depends on:** none
- **Context:** Add a pure module under public/lib that resolves a shortcut's effective binding from SHORTCUTS plus an overrides object and validates overrides against protected terminal keys, duplicates and unknown ids. No DOM, no network. Add the generated list of shortcut ids that the schema will consume.
- **Scope:** D-4, D-5, D-6, D-7
- **Acceptance:**
  - Unit tests cover resolution for linux and mac, null unbinding, an unknown id, a duplicate key between two shortcuts and every protected key through violatesProtectedKeys.
  - A test fails when the generated id list and SHORTCUTS differ, and when SHORTCUTS gains an entry with no resolution.
  - Existing shortcut behaviour is byte-identical with no overrides, proved by the current shortcuts tests passing unchanged.

### K2 — keybindings in the config schema, validated on save

- **Epic:** I
- **Wave:** 1
- **Sprint:** 1
- **Depends on:** K1
- **Context:** Add the keybindings property to config.schema.json from the K1 id list and validate it in config-editor.mjs with the K1 rules, so the server and the editor cannot disagree. The editor state payload carries the effective bindings for the table. Server modules stay tsc strict.
- **Scope:** D-5, D-6
- **Acceptance:**
  - Saving an invalid keybinding is refused with a problem naming the shortcut id and the reason, and the file on disk is unchanged.
  - A config file with an invalid keybinding loads with a warning and the default binding for that id.
  - The schema-property enforcement test passes with keybindings declared as a named custom editor.

### K3 — Page-side dispatch, keybar and Help use effective bindings

- **Epic:** I
- **Wave:** 1
- **Sprint:** 1
- **Depends on:** K1
- **Context:** Make the page-side dispatch path, the keybar and the Help text read effective bindings so an app-scope shortcut rebound in the config works immediately after save and everything that shows a shortcut shows the new one.
- **Scope:** D-4, D-7
- **Acceptance:**
  - An e2e flow rebinds an app-scope shortcut, saves, and the new key fires the action while the old key does nothing, without a restart.
  - The Help text and the keybar show the rebound key. A protected terminal key still reaches the terminal.
  - Unbinding with null removes the shortcut from the keybar and from Help.

### K4 — Electron main reads keybindings at startup

- **Epic:** I
- **Wave:** 2
- **Sprint:** 2
- **Depends on:** K2
- **Context:** Make desktop-menu.mjs and the main-scope dispatch in main.mjs build from effective bindings read from the config at startup. No new page-to-main channel. Main-scope bindings apply after a restart.
- **Scope:** D-4, D-5, D-6
- **Acceptance:**
  - A unit test builds the native menu template with an override and finds the new accelerator and none for an unbound shortcut.
  - An e2e flow with a rebound main-scope shortcut in the config before launch triggers it with the new key and not the old one.
  - An invalid value in the file leaves the default accelerator and logs one warning.

### K5 — Key-capture editor for keybindings

- **Epic:** I
- **Wave:** 2
- **Sprint:** 2
- **Depends on:** K2, K3
- **Context:** A custom editor table in the config editor listing every shortcut with its current binding, a press-a-key capture, a reset and an unbind. It must be fully operable by keyboard. Main-scope rows say they apply after a restart. Conflicts show at once with the other shortcut named.
- **Scope:** D-4, D-5, D-6, D-7
- **Acceptance:**
  - Capture starts from a focusable button, Esc cancels it, Backspace or Delete unbinds, and focus returns to the row. No capture traps focus.
  - A protected key or a duplicate shows a problem naming the cause and blocks save, and the problem is announced to assistive technology.
  - Axe scans pass in light and dark for the table, an open capture and a conflict. Screenshots at desktop and 390 px widths are read.

### T1 — Fix the light-theme black frame around the terminal

- **Epic:** II
- **Wave:** 0
- **Sprint:** 1
- **Depends on:** none
- **Context:** Issue 107. The xterm viewport background is black in the light theme and shows as a thick frame around the rendered terminal. Use the terminal background token in both themes. Raw colours stay in tokens.css.
- **Scope:** D-7
- **Acceptance:**
  - A light-theme screenshot of a terminal pane shows no black frame and is read as part of the change.
  - The dark theme is pixel-equivalent to before within the existing contrast and axe tests.
  - The design-token check passes and no raw colour is added outside tokens.css.

### T2 — Light and dark appearance assertions

- **Epic:** II
- **Wave:** 1
- **Sprint:** 1
- **Depends on:** T1
- **Context:** Nothing asserts on light-theme appearance today. Add e2e assertions in both themes that sample the terminal pane, the board canvas and pane surfaces and fail on an unexpected black or off-token edge. Sample computed styles and rendered pixels, not a screenshot diff.
- **Scope:** D-7
- **Acceptance:**
  - Reverting the T1 fix makes the new assertion fail, shown once and recorded in the PR.
  - The assertions run in both themes and cover the terminal, the board canvas and a pane header.
  - The added e2e time is reported against the X2 budget.

### X1 — Classify every test file

- **Epic:** III
- **Wave:** 0
- **Sprint:** 1
- **Depends on:** none
- **Context:** Read all 100 unit files and 63 e2e files and classify each as keep, split, demote or delete under D-1, with a reason and the external system involved. Also list every axe scan with the UI state it scans and mark duplicates of the same state. The output is a reviewed document in docs, not code changes.
- **Scope:** D-1, D-2, D-9
- **Acceptance:**
  - Every test file appears exactly once with a verdict, a one-line reason and the external system or none.
  - Every split names the test titles that go each way. Every delete names what already covers it.
  - The axe duplicate list names the files and the state. The operator reviews the document before X4 starts.

### X2 — Per-file timing report and a time budget that may only shrink

- **Epic:** III
- **Wave:** 0
- **Sprint:** 1
- **Depends on:** none
- **Context:** Measure before changing anything. Make the e2e step print per-file wall time and the slowest files, record the current total as a budget, and fail the gate when the total grows past it. Follow the size-budget ratchet pattern in scripts. Report launch counts per file.
- **Scope:** D-3
- **Acceptance:**
  - The gate output ends the e2e step with the ten slowest files and the total, from one real run recorded in the PR.
  - A ratchet check fails when the recorded total is exceeded and passes when it shrinks, with unit tests for both.
  - No test is changed in this ticket.

### X3 — External test tier mechanism

- **Epic:** III
- **Wave:** 1
- **Sprint:** 1
- **Depends on:** X1
- **Context:** Add a naming convention and a pnpm script for the external tier, exclude it from scripts/ci-local.sh, and add a check script that fails when the merge gate would run an external-tier file or an external file imports from the gate-only kit. No tests move yet.
- **Scope:** D-1, D-2
- **Acceptance:**
  - A pnpm test:external script runs only the external tier and ci-local.sh runs none of it.
  - The check script has unit tests for both directions of leakage and runs in the gate.
  - The convention is documented in ARCHITECTURE.md with one example file moved as a worked example.

### X4 — Carry out the audit

- **Epic:** III
- **Wave:** 2
- **Sprint:** 2
- **Depends on:** X1, X3
- **Context:** Apply the reviewed X1 document: delete, split and demote tests, and collapse duplicate axe scans of the same state. Do it in small commits by area so each can be reverted alone. Do not weaken any assertion that pins our own contract.
- **Scope:** D-1, D-2, D-3, D-9
- **Acceptance:**
  - Every verdict in the reviewed X1 document is applied or deferred with a stated reason, and the document is updated with the outcome.
  - The unit and e2e pass counts and the X2 total before and after are in the PR, and the X2 budget is lowered to the new total.
  - No axe scan of a distinct state is removed, shown by the scan list before and after.

### X5 — Run e2e files in parallel inside one runner

- **Epic:** III
- **Wave:** 2
- **Sprint:** 2
- **Depends on:** X2
- **Context:** The e2e script runs with test-concurrency 1. The harness already gives each launch a private display, tmux server, config and storage. Make that safe for N files at once by removing any shared port, path or socket, then raise the concurrency. Billable minutes fall only if the work runs on more cores of the same runner.
- **Scope:** D-3
- **Acceptance:**
  - The full e2e suite passes three times in a row at the new concurrency on this host with no new flake, and the three timings are in the PR.
  - Any shared resource found is listed with its fix. The concurrency is chosen from the runner's core count, not hard-coded.
  - The X2 budget is lowered to the measured total.

### X6 — Weekly external tier as a GitHub Actions job

- **Epic:** III
- **Wave:** 2
- **Sprint:** 2
- **Depends on:** X3
- **Context:** Add a workflow that runs pnpm test:external on a weekly schedule and on manual dispatch, and opens or updates one issue when it fails. Keep it lean in minutes. It cannot run until billing is restored, so the first live run is an operator step on this ticket.
- **Scope:** D-2, D-8
- **Acceptance:**
  - The workflow passes actionlint and pins actions to commit SHAs like ci.yml.
  - The issue open-or-update logic is a script with unit tests that stub gh, covering no existing issue, an existing open issue and a passing run that closes nothing.
  - The ticket records the first manual dispatch result once billing is restored, as an operator step.

### X7 — Resolve the flaky tabs test

- **Epic:** III
- **Wave:** 2
- **Sprint:** 2
- **Depends on:** X1
- **Context:** Issue 45. The overflowing tabs test asserts the left arrow is disabled before focus mode settles. Find whether it is a race in our code or Chromium timing. Fix ours, or split and demote the external part under D-1.
- **Scope:** D-1
- **Acceptance:**
  - The cause is stated with evidence from a reproduction, and the test passes fifty runs in a row in isolation.
  - If part is demoted, the part that pins our own tab-overflow behaviour stays in the gate.
  - Issue 45 is closed by the PR.

### X8 — Make the gate fit the Actions job

- **Epic:** III
- **Wave:** 3
- **Sprint:** 2
- **Depends on:** X4, X5
- **Context:** The workflow times out at twenty minutes. With the audit done and parallelism in place, set the real e2e budget from measurement, tune the workflow's timeout to that plus margin, and cache what is cached cheaply, such as the Electron binary. Billing must be restored before a live run can prove it.
- **Scope:** D-3, D-8
- **Acceptance:**
  - The local gate wall time on this host is reported against the thirty minute baseline and fits the workflow timeout with margin.
  - The workflow timeout and the X2 budget are set from the measurement and recorded in the PR.
  - The first Actions run after billing is restored is recorded on the ticket as an operator step.

## References

- `.github/workflows/ci.yml:24` — the gate job's timeout-minutes is 20.
- `package.json:32` — test:e2e runs with test-concurrency 1 over all e2e files.
- `scripts/ci-local.sh:64` — the unit and e2e steps of the gate.
- `public/lib/shortcuts.js:44` — the SHORTCUTS registry and the protected-key rule at line 7.
- `public/lib/config-schema.js:40` — CUSTOM_EDITORS, where a named custom editor is declared.
- `desktop-menu.mjs:1` — builds the native menu from SHORTCUTS.
- `main.mjs:116` — the application menu is built once at startup.
- `public/styles/panes.css:1` — the xterm viewport rule behind issue 107.
- `test/e2e/harness.mjs:83` — launchCockpit, the hermetic per-test app launch.
- `test/e2e/a11y-kit.mjs:16` — assertAccessible, the axe entry point used across e2e files.

## Handoff Brief

**Authored:** 2026-12-21 at caf73c7
**Exit:** 1 sprint block

### Decisions

D-1 through D-9 above are binding. The operator chose a separate external tier run weekly, all shortcuts rebindable with main-scope applying after a restart, a GitHub Actions job for the weekly tier, and speed as a goal because Actions minutes cost money. The operator asked for a milestone, epics and tickets, so the exit is a sprint block.

### Rejected approaches

- Delete external-behaviour tests outright. Loses early warning when an Electron, Chromium or tmux upgrade breaks us.
- Report only. Leaves the suite slow and flaky for another sprint.
- Page-side shortcuts only. Leaves quit, zoom and devtools, the keys most likely to collide, fixed.
- Live rebuild of the native menu through a new page-to-main channel. More machinery than a set-once setting needs.
- A local scheduled task or a cw job for the weekly run. Rejected for a GitHub job until that is shown impossible.
- Sharding e2e across runners. Cuts wall time but not billable minutes.

### Evidence

See References. Of the last 100 CI runs 95 failed and 3 passed, the last on 2026-11-09, and the runs since mid-November lasted under five minutes, the latest with a billing message. The e2e suite took 1,758,816 ms on a quiet desktop and 1,734,152 ms on the #104 tip, against a 20 minute workflow timeout.

### Do not re-adjudicate

Fixing the billing block is the operator's. Axe stays, only duplicate scans of one state collapse. No new product features beyond rebinding. The Exit 1 choice stands because a milestone and epics were requested.

### Orchestrator brief

- **Drives:** File the sprint block after approval through sprint-buildout. Confirm merged prerequisites before each wave.
- **Gates:** The operator reviews the X1 classification document before X4 starts. Harden K5 and X5 with harden-ticket before dispatch. Any live Actions run is an operator step.
- **Terminal state:** Rebinding works end to end with the restart caveat on main-scope rows, issue 107 is closed with a regression assertion, the external tier runs weekly, and the local gate fits the Actions job timeout with the budget ratcheted down.

## Issues

Issues: [v0.3.0 — Rebindable shortcuts, light-theme correctness and a faster, honest test suite](https://github.com/mattwwarren/cw-cockpit/milestone/2)
- Epic I #108 covers K1 #111, K2 #112, K3 #113, K4 #114 and K5 #115.
- Epic II #109 covers T1 #116 and T2 #117.
- Epic III #110 covers X1 #118, X2 #119, X3 #120, X4 #121, X5 #122, X6 #123, X7 #124 and X8 #125.
- Pulled in or linked: #28 and #34 (flaky tests, with X5 and X7), #52 and #18 (config editor, with K5), #44 (keybindings parent), #107 (superseded by T1) and #45 (superseded by X7).
