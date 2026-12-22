# RFC 0002 test audit

- **Ticket:** #118 (RFC 0002, X1)
- **Audited commit:** `0135ae99a91ae368a5ecf0369896d31dd55a6b8e`
- **Status:** awaiting operator review (blocks X4, #121)
- **Scope:** 167 test files, 151 distinct axe scan variants at 128 call sites. This document changes no test; X4 carries out the reviewed verdicts.
- **Method:** every file was read in full and classified per title. The audit is a reading of the source: no test was run for it.

**Totals by verdict**

_To be filled._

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

_To be filled._

### E2E

_To be filled._

## Split and delete detail

_To be filled._

## Axe scans

_To be filled._

## Duplicate axe scans

_To be filled._

## Machine-dependent results

_To be filled._

## Files that are not test files

_To be filled._
