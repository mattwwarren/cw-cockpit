---

name: ui-change
description: Use for ANY change to public/ (JS, CSS, HTML), interface layout, styling, navigation, status display or keyboard behaviour, for "add a feature to the cockpit", and when reviewing such a change. Encodes the change loop that keeps the cockpit consistent, accessible and modular - read ARCHITECTURE.md, DESIGN.md and UX-CONVENTIONS.md, reuse before inventing, write the e2e flow first, read the screenshots, run scripts/ci-local.sh.
---

# ui-change

The contract for changing the cockpit's interface. It is written for Claude and for
Codex/GPT sessions alike (AGENTS.md points here); it is plain instructions, so follow
it from the file if your tool has no skill loader. The operator speaks in product
terms and cannot police consistency, so this loop and the gates are what do.

## From product request to acceptance test

The operator describes features as product behaviour ("I want to see a markdown file
next to my terminal"). Everything technical is yours to decide.
1. **Restate the request as acceptance criteria**: a short list of things a user can
   see and do, each checkable ("Opening a .md file from the tree shows it in a pane;
   Esc closes it and focus returns to the tree row"). Not implementation steps.
2. **Check [UX-CONVENTIONS.md](../../../UX-CONVENTIONS.md)**: list the conventions that
   apply (keys, tabs, panes, focus, chrome). If the request implies a convention that
   is not written down, add it to that file with an e2e test and **flag it to the
   operator** in your report so they can object. Check its "Known gaps": do not build
   on top of behaviour that does not exist yet.
3. **Decide every technical question yourself**: module layout, naming, state shape,
   which existing component to reuse, which token, how to test. Do not ask the
   operator about these. Pick the option the architecture and conventions favour and
   say what you picked in the report.
4. **Ask the operator only genuine product questions** (what should happen, for whom,
   what is out of scope) and only when the answer changes what a user sees. Ask them
   together, each with 2-3 options and your recommendation, then continue with the
   recommendation if you cannot get an answer and the choice is reversible. Never ask
   "should I write tests" or "which file".
5. Write the criteria down at the top of your e2e test as comments; the test is the
   acceptance test.

## The change loop

1. **Orient.** Read [ARCHITECTURE.md](../../../ARCHITECTURE.md) (module map, where new
   code goes, the gates), [DESIGN.md](../../../DESIGN.md) (principles and checklist) and
   [UX-CONVENTIONS.md](../../../UX-CONVENTIONS.md). Read the files you will touch.
   Re-check the tree and the branch state; do not rely on earlier orientation.
2. **Reuse before inventing.** Search for the component, class, token, label and
   wording that already exist (`public/core/dom.js`, `public/features/`, `public/styles/`,
   `tokens.css`, the current UI text). Same job, same control, same words. Extend a
   shared rule instead of adding an isolated style. Name the thing you reused in
   your report, or say why nothing fit.
3. **Plan the placement** with the ARCHITECTURE.md rules: pure logic to `public/lib/`
   with a node unit test; DOM behaviour to a new `public/features/<name>.js` with
   `public/styles/<name>.css`; raw values to `tokens.css`; key bindings to
   `public/lib/shortcuts.js` (the registry: add the entry there, never a key listener).
4. **E2E first.** Write `test/e2e/<name>.e2e.mjs` (or extend one; copy
   `test/e2e/boot.e2e.mjs` as the template) using `launchCockpit`:
   drive the feature the way a user does (clicks and key presses, not internal calls),
   assert the criteria, call `assertAccessible(page, "<label>")` for each new surface
   or state (dialog, menu, drawer open), and `c.shot("<state>")` for every state worth
   looking at (default, empty, error, long content, focused). Put pure decisions in a
   `lib/` module with a unit test written first. Run them and watch them **fail for
   the right reason** (the missing behaviour, not a typo).
5. **Implement** in new, single-purpose modules. Wire from `app.js` only. Tokens only.
   Every file under 400 lines. Semantic elements, accessible names, visible focus,
   targets of at least 24x24 px, a keyboard route for every action, focus returned to
   the invoking control when a menu or dialog closes. Cover loading, empty, error,
   disconnected and selected states where they apply (DESIGN.md).
6. **Run `pnpm test:e2e`** (add `pnpm test` for lib changes). Then **Read every
   screenshot your change touched** in `test-results/<test-file>/<name>.png` with the
   Read tool and describe what you see: layout, truncation, overlap, contrast, focus
   ring, whether the last terminal row is visible. A screenshot you did not open is
   unverified. If it looks wrong, fix it and rerun even though the test passed.
7. **Run `scripts/ci-local.sh`** until it prints `GATE PASSED`. Fix the cause of a
   failure; never loosen or suppress the check.
8. **Report** (AGENTS.md): the acceptance criteria and where each is tested; the
   screenshots you read and what they showed; keyboard and accessibility evidence
   (axe scan labels, keys exercised); what you reused; conventions you added; and
   **what you did not verify** (see below). Do not claim usability or accessibility
   from code inspection alone.

## Do not

- No raw colours, `font-size` px or `z-index` numbers outside `public/styles/tokens.css`.
  No inline `element.style.*` except computed geometry or a `--custom` property. To
  change look, toggle a class.
- No app-level key binding outside the shortcut registry `public/lib/shortcuts.js`
  (menu, dispatcher, terminal pass-through and Help text are generated from it). Keys
  internal to a focused widget under a standard ARIA pattern (arrows in a tablist,
  divider or list; Esc and Enter on the focused control) are not app shortcuts and stay
  in their widget module. Never bind a protected terminal key (UX-CONVENTIONS.md).
- No file over 400 lines. Never edit `scripts/size-budget.json` upward or add an
  exemption; split the file. If you shrink a ratcheted file, lower its entry.
- No new entry in `test/e2e/axe-allowlist.json`, ever, without the operator's explicit
  approval. Fix the violation. When you fix one, delete its entry.
- No suppression comments (`@ts-ignore`, `biome-ignore`, `# noqa`, ...), no weakened
  or skipped checks, no `--no-verify`.
- No new dependency unless it is at least 14 days old (pnpm enforces this; never lower
  the rule); pin exact versions.
- No imports against the layering (`lib` <- `core` <- `features` <- `app`), and no new
  load-time import cycles between feature modules (see ARCHITECTURE.md).
- Do not touch the operator's real tmux server (`-L cw-cockpit`), config in
  `~/.config/cw-cockpit/`, or Electron storage. Use the e2e harness, or
  `COCKPIT_DESKTOP_PORT=0` for an ad-hoc run, and kill what you start.
- Do not copy patterns from `public/config-dialog.js`; it is legacy.
- Do not add features inside the polling/servers/launch/menu/tree import cycle by
  adding more cross-imports; put shared things in `core/`.

## What you usually cannot verify

State these in the report when relevant instead of implying coverage:
- Real `claude` and `cw` success paths (stubbed in e2e), macOS, a real desktop
  window manager (Xvfb + icewm only), window-edge resizing.
- Phone and narrow layouts, unless you exercised them.
- Screen-reader output beyond what axe checks; axe cannot judge whether a label is
  meaningful or a focus order is sensible, so reason about those and say so.
- Anything the token gate cannot catch (see "Known gaps in the gates" in
  ARCHITECTURE.md): colours in SVG attributes, `font` shorthand, system colours. Check
  these by reading your diff.

## Reviewing a UI change

Use the `ux-reviewer` agent (`.claude/agents/ux-reviewer.md`) or follow its steps:
review the diff against DESIGN.md's checklist and UX-CONVENTIONS.md, run
`pnpm test:e2e`, Read the screenshots, and report blocking findings separately from
optional suggestions, each with trigger, user-visible problem and task impact.
