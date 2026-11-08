# Agentic Harness + UX Wave 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make modularity, design consistency, keyboard behaviour and accessibility *enforced by the merge gate*, then fix the operator's wave-1 UX defects and redesign the config editor on top of that harness.

**Architecture:** Front-end splits into native ES modules served from a token-prefixed static route; all raw design values move into one tokens stylesheet; new gate scripts (size budget, design tokens) and a hermetic Electron end-to-end suite (playwright-core + axe-core) join `scripts/ci-local.sh`. Feature tasks then land as small modules with e2e coverage.

**Tech Stack:** Electron 45, Node ≥22.12 (`node --test`), xterm.js 5.5, plain ESM + CSS custom properties, biome, tsc (checkJs), pnpm 11 (two-week release-age rule), playwright-core 1.64.1, axe-core 4.14.0, tmux, Xvfb.

**Spec:** `docs/superpowers/specs/2026-11-08-agentic-harness-design.md` (read it first — the UX conventions section is acceptance criteria for Tasks 5–10).

## Global Constraints

- Merge gate is `scripts/ci-local.sh`; it must pass at the end of every task. Never skip, weaken or suppress a check.
- No suppression comments (`@ts-ignore`, `@ts-expect-error`, `biome-ignore`, `# noqa`, `# type: ignore`, …).
- New dependencies must be ≥14 days old (`minimumReleaseAge: 20160` is enforced by pnpm). Use exactly `playwright-core@1.64.1` and `axe-core@4.14.0`, pinned exact (no `^`).
- Size budget: every source file ≤ 400 lines; files already over budget are listed in `scripts/size-budget.json` and may only shrink.
- Raw colours, raw `font-size` px values and raw `z-index` numbers appear only in `public/styles/tokens.css`.
- Every key binding is defined only in `public/lib/shortcuts.js`.
- Server modules (`*.mjs` at repo root) stay `tsc --strict` clean.
- Always run tmux with `-u`; never poll `cw list` / `cw status` (see `CLAUDE.md`).
- E2E tests never touch the operator's real tmux server, config files, or Electron storage (use `COCKPIT_TMUX_SOCKET`, `COCKPIT_CONFIG`, `COCKPIT_SERVER_CONFIG`, `COCKPIT_USER_DATA`, temp dirs).
- Interface work follows `DESIGN.md` and (from Task 5 on) `UX-CONVENTIONS.md` and `.claude/skills/ui-change/SKILL.md`.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never amend.

## File structure (end state)

```
public/
  index.html                 markup only; <link> styles + one <script type="module">
  app.js                     wiring only: imports features, starts polling
  lib/                       pure logic, no DOM — unit-tested under node
    layout.js                layout tree: leavesOf, serializeNode, cleanSpec, specLeaves
    shortcuts.js             THE key-binding registry (also imported by desktop-menu.mjs)
    tab-order.js             positional tab cycling + focus-mode settle state machine
  core/                      shared DOM helpers + state
    dom.js                   el(), closestFrom(), focus helpers
    store.js                 guarded localStorage wrapper
    api.js                   token-carrying fetch/ws helpers
  features/                  one module per UI concern
    rail.js                  sessions/cw rail (renderList, renderCwStatus, ticketView)
    panes.js                 pane create/mount/connect/focus/dispose, splits, dividers
    tabs.js                  tab strip, tab groups, focus mode, overflow
    persistence.js           layout save/restore
    tree.js                  workspace tree + gestures
    menu.js                  shared launcher/context menu
    servers.js               servers drawer
    keyboard.js              dispatcher: registry → actions; terminal pass-through
    desktop-chrome.js        title row, menu buttons, window buttons
    config-editor/           list+detail editor (Task 9)
  styles/
    tokens.css               ONLY place for raw values (light + dark)
    base.css                 reset, typography, focus ring
    <component>.css          one per feature (sidebar, tabs, panes, menu, dialog, …)
scripts/
  check-size-budget.mjs      gate: ≤400 lines, shrink-only ratchet
  size-budget.json           ratchet: existing over-budget files → line counts
  check-design-tokens.mjs    gate: no raw design values outside tokens.css
  lib/size-budget.mjs        pure logic for the size gate (unit-tested)
  lib/design-tokens.mjs      pure logic for the token gate (unit-tested)
test/
  size-budget.test.mjs, design-tokens.test.mjs, layout.test.mjs,
  shortcuts.test.mjs, tab-order.test.mjs, static-modules.test.mjs
  e2e/
    harness.mjs              hermetic launch: Xvfb, temp root/config/userData, tmux socket
    axe.mjs                  inject axe-core, run, compare to allowlist
    axe-allowlist.json       known violations (ratchet; Task 10 empties it)
    *.e2e.mjs                flows
ARCHITECTURE.md, UX-CONVENTIONS.md
.claude/skills/ui-change/SKILL.md, .claude/agents/ux-reviewer.md
```

The exact module names under `features/` may be adjusted by Task 2's implementer if a seam proves wrong, but every module must be ≤400 lines and have a single concern; record any deviation in `ARCHITECTURE.md` (Task 5).

---

### Task 1: Token-prefixed module route + stylesheet extraction (no visible change)

**Files:**
- Modify: `server.mjs` (static route, ~lines 89–103 and the request handler ~360–420)
- Modify: `public/index.html` (remove `<style>`, add `<link>`s)
- Create: `public/styles/tokens.css`, `public/styles/base.css`, one `public/styles/<component>.css` per existing CSS section (desktop menubar, sidebar/rail, tabs, panes, tree, menu, servers, dialog — whatever sections the current `<style>` block has)
- Test: `test/static-modules.test.mjs`

**Interfaces:**
- Produces: URL scheme `/m/<token>/<path-under-public>` serving `.js` (`text/javascript; charset=utf-8`) and `.css` (`text/css; charset=utf-8`) from `public/`. `index.html` references `/m/__T__/styles/….css` (server already substitutes `__T__` on `/`).
- Produces: CSS custom properties in `tokens.css` that every later task uses. Must include at least: all existing colour vars (`--bg --panel --fg --muted --line --line-soft --accent --warn --bad --ok --term-bg --term-fg` …, light and dark), new `--on-accent` (text on accent/bad/warn fills, currently `#fff`), `--shadow-menu` (currently `4px 4px 0 rgba(0,0,0,.25)`), `--font-body --font-label --font-meta` plus a `--font-icon` for the 16/18/20px glyph buttons, `--z-menubar --z-menu --z-dialog`, spacing scale `--space-1..6` (4/6/8/12/16/24px) and `--target-min: 24px`.

- [ ] **Step 1: Write the failing route test** — `test/static-modules.test.mjs`. Boot the server the way `test/launcher.integration.test.mjs` does (read it for the pattern: env `COCKPIT_TOKEN`, port 0 / parse "listening" line, temp `COCKPIT_CONFIG`). Assert:

```js
// 200 + JS mime for a module with the right token in the path
assert.equal((await get(`/m/${TOKEN}/app.js`)).status, 200);
assert.match((await get(`/m/${TOKEN}/app.js`)).headers.get("content-type"), /javascript/);
assert.match((await get(`/m/${TOKEN}/styles/tokens.css`)).headers.get("content-type"), /text\/css/);
// wrong / missing token
assert.equal((await get(`/m/nope/app.js`)).status, 403);
// traversal and disallowed types
assert.equal((await get(`/m/${TOKEN}/../server.mjs`)).status, 404);
assert.equal((await get(`/m/${TOKEN}/%2e%2e/server.mjs`)).status, 404);
assert.equal((await get(`/m/${TOKEN}/index.html`)).status, 404);
assert.equal((await get(`/m/${TOKEN}/globals.d.ts`)).status, 404);
// index references the stylesheets with the real token substituted
const html = await (await get(`/?t=${TOKEN}`)).text();
assert.ok(html.includes(`/m/${TOKEN}/styles/tokens.css`));
assert.ok(!html.includes("<style"));
```

- [ ] **Step 2:** Run `node --test test/static-modules.test.mjs` → FAIL (404s / `<style` present).
- [ ] **Step 3: Implement the route.** In the request handler, before the query-token check, match `^/m/([^/]+)/(.+)$`. Verify group 1 with the existing constant-time `tokenOk`; 403 on mismatch. Decode group 2, reject if it contains `\0`; resolve `join(publicDir, rel)`, `realpath` it, require the result to start with `realpath(publicDir) + sep`, require extension `.js` or `.css`; else 404. Same `ALLOWED_HOSTS` check as other routes. Cache header: `no-store` (dev tool; avoids stale modules after restart).
- [ ] **Step 4: Extract CSS.** Move the `<style>` contents into the files above *verbatim*, except: every raw colour, `rgba(…)`, font-size px, z-index number and shadow becomes a `var(--…)` defined in `tokens.css` (keep the exact computed values — this task is no-visible-change). Keep the light/dark structure the current `:root` uses. Order the `<link>`s tokens → base → components.
- [ ] **Step 5:** Run `node --test test/static-modules.test.mjs` → PASS.
- [ ] **Step 6: Visual parity check.** Before and after, run
  `COCKPIT_DESKTOP_PORT=0 COCKPIT_SMOKE=1 COCKPIT_SHOT=<scratch>/t1-{before,after}.png pnpm desktop` (stash the change for "before"), Read both PNGs, confirm they match. Also open the config dialog the same way with `COCKPIT_SMOKE_JS='document.getElementById("treeconfig").click()'`.
- [ ] **Step 7:** `scripts/ci-local.sh` → `GATE PASSED`.
- [ ] **Step 8: Commit** — `git add server.mjs public test/static-modules.test.mjs && git commit -m "Serve front-end modules and styles from a token-prefixed route; move CSS into token-based stylesheets"`

### Task 2: Split `public/app.js` into modules; extract pure layout logic (no visible change)

**Files:**
- Modify: `public/app.js` (becomes wiring only), `public/index.html` (one `<script type="module" src="/m/__T__/app.js">`; xterm UMD tags stay as classic scripts *before* it; `config-dialog.js` stays a classic script for now but is served via `/m/__T__/config-dialog.js`)
- Modify: `server.mjs` (drop now-unused `/app.js` and `/config-dialog.js` allowlist entries)
- Modify: `tsconfig.json` only if needed for ESM in `public/` (keep `checkJs`)
- Create: `public/lib/layout.js`, `public/core/{dom,store,api}.js`, `public/features/{rail,panes,tabs,persistence,tree,menu,servers}.js` (+ `desktop-chrome.js` holding the parked title-bar code from the top of today's `app.js`)
- Test: `test/layout.test.mjs`

**Interfaces:**
- Produces (pure, `public/lib/layout.js`, no DOM access, importable from node):
  - `leavesOf(node) → pane[]` — node is `{t:"p", pane}` | `{t:"s", dir, ratio, a, b}` as used today
  - `serializeNode(node) → spec`, `cleanSpec(raw, depth=0) → spec|null`, `specLeaves(spec) → leafSpec[]`
  - Signatures and behaviour identical to the current functions in `app.js` (~lines 381, 877, 895, 964); move, don't rewrite.
- Produces: each feature module exports an `init…(deps)` or named functions; `app.js` wires them. Shared mutable state (panes Map, tabList, activeTab, launchInfo, cw) lives in one `public/core/state.js` exporting a single `state` object — no module-level `let` shared across modules.
- Dependency direction: `lib/` ← `core/` ← `features/` ← `app.js`. `lib/` imports nothing from the others. Features may import each other's exported functions (ESM cycles are fine when used at call time, not at module evaluation).

- [ ] **Step 1: Write failing tests** — `test/layout.test.mjs`:

```js
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanSpec, leavesOf, serializeNode, specLeaves } from "../public/lib/layout.js";

const leaf = (key) => ({ t: "p", pane: { key, kind: "tmux", sid: key, label: key } });
const split = (a, b) => ({ t: "s", dir: "row", ratio: 0.5, a, b });

test("leavesOf walks splits left to right", () => {
  assert.deepEqual(leavesOf(split(leaf("a"), split(leaf("b"), leaf("c")))).map((p) => p.key), ["a", "b", "c"]);
});
test("serializeNode → cleanSpec round-trips", () => {
  const spec = serializeNode(split(leaf("a"), leaf("b")));
  assert.deepEqual(cleanSpec(JSON.parse(JSON.stringify(spec))), spec);
});
test("cleanSpec rejects garbage and over-deep trees", () => {
  assert.equal(cleanSpec(null), null);
  assert.equal(cleanSpec({ t: "x" }), null);
  let deep = { t: "p", k: "tmux", id: "a" };
  for (let i = 0; i < 64; i++) deep = { t: "s", d: "row", r: 0.5, a: deep, b: { t: "p", k: "tmux", id: "b" } };
  assert.equal(cleanSpec(deep), null);
});
test("specLeaves lists leaf specs in order", () => {
  const spec = serializeNode(split(leaf("a"), leaf("b")));
  assert.equal(specLeaves(spec).length, 2);
});
```

  Adjust field names (`k`, `id`, `d`, `r`, depth limit) to whatever the *current* `serializeNode`/`cleanSpec` produce — read them first; the test pins today's behaviour, it does not invent a new format.
- [ ] **Step 2:** `node --test test/layout.test.mjs` → FAIL (module missing).
- [ ] **Step 3: Move code.** Cut `app.js` along its existing section comments (`// ---------- tabs, panes, split layouts`, `layout persistence`, `cockpit-hosted terminals`, `workspace tree + launcher`, `launcher menu`, `launching`, `split a pane`, `+ button`, `tree gestures`). Move, don't rewrite; rename only where a name collides. Every resulting file ≤400 lines.
- [ ] **Step 4:** `node --test test/layout.test.mjs` → PASS.
- [ ] **Step 5: Behaviour parity.** Same before/after smoke screenshots as Task 1 Step 6, plus a manual-equivalent smoke via `COCKPIT_SMOKE_JS` that clicks a tree node's `⋯` and opens the launcher menu; the `SMOKE …` line counts must match before/after. Check the DevTools console is clean: run smoke with `COCKPIT_SMOKE_JS` that returns `window.__errors` after installing an `error` listener first thing in `app.js` *only for this check* (do not commit the listener).
- [ ] **Step 6:** `scripts/ci-local.sh` → `GATE PASSED`.
- [ ] **Step 7: Commit** — `git commit -m "Split the front end into single-purpose ES modules; extract pure layout logic with tests"`

### Task 3: Size-budget and design-token gates

**Files:**
- Create: `scripts/lib/size-budget.mjs`, `scripts/check-size-budget.mjs`, `scripts/size-budget.json`
- Create: `scripts/lib/design-tokens.mjs`, `scripts/check-design-tokens.mjs`
- Modify: `scripts/ci-local.sh` (two new `run` steps right after "no suppression comments")
- Test: `test/size-budget.test.mjs`, `test/design-tokens.test.mjs`

**Interfaces:**
- Produces: `sizeViolations(files: {path: string, lines: number}[], ratchet: Record<string, number>, limit = 400) → string[]`
- Produces: `tokenViolations(files: {path: string, text: string}[]) → string[]`

- [ ] **Step 1: Write failing tests.**

`test/size-budget.test.mjs`:
```js
import assert from "node:assert/strict";
import { test } from "node:test";
import { sizeViolations } from "../scripts/lib/size-budget.mjs";

test("new file over budget fails", () => {
  assert.match(sizeViolations([{ path: "a.js", lines: 401 }], {})[0], /a\.js: 401 lines > 400/);
});
test("file at budget passes", () => assert.deepEqual(sizeViolations([{ path: "a.js", lines: 400 }], {}), []));
test("ratcheted file may not grow", () => {
  assert.match(sizeViolations([{ path: "big.js", lines: 901 }], { "big.js": 900 })[0], /grew/);
});
test("ratcheted file that shrank must lower its entry", () => {
  assert.match(sizeViolations([{ path: "big.js", lines: 850 }], { "big.js": 900 })[0], /lower .*850/);
});
test("ratcheted file now under budget must drop its entry", () => {
  assert.match(sizeViolations([{ path: "big.js", lines: 300 }], { "big.js": 900 })[0], /remove/);
});
test("ratchet entry for a missing file fails", () => {
  assert.match(sizeViolations([], { "gone.js": 900 })[0], /gone\.js.*remove/);
});
test("exact ratchet count passes", () => assert.deepEqual(sizeViolations([{ path: "big.js", lines: 900 }], { "big.js": 900 }), []));
```

`test/design-tokens.test.mjs`:
```js
import assert from "node:assert/strict";
import { test } from "node:test";
import { tokenViolations } from "../scripts/lib/design-tokens.mjs";

const css = (text, path = "public/styles/x.css") => tokenViolations([{ path, text }]);
const js = (text, path = "public/features/x.js") => tokenViolations([{ path, text }]);

test("tokens.css may hold raw values", () => assert.deepEqual(css(":root{--a:#fff;--z:5}", "public/styles/tokens.css"), []));
test("hex colour in a component stylesheet fails", () => assert.equal(css(".a{color:#fff}").length, 1));
test("rgba() fails", () => assert.equal(css(".a{box-shadow:0 0 0 rgba(0,0,0,.2)}").length, 1));
test("hsl() fails", () => assert.equal(css(".a{color:hsl(0 0% 0%)}").length, 1));
test("named white/black fails", () => assert.equal(css(".a{color:white}").length, 1));
test("raw font-size px fails", () => assert.equal(css(".a{font-size:13px}").length, 1));
test("raw px inside font shorthand fails", () => assert.equal(css(".a{font:600 11px/1 monospace}").length, 1));
test("raw z-index fails", () => assert.equal(css(".a{z-index:20}").length, 1));
test("var() and color-mix with vars pass", () =>
  assert.deepEqual(css(".a{color:var(--fg);background:color-mix(in srgb,var(--accent) 10%,transparent);font:var(--font-meta)/1 monospace;z-index:var(--z-menu)}"), []));
test("id selectors that look like hex are not colours", () => assert.deepEqual(css("#add,#cafe{color:var(--fg)}"), []));
test("hex colour string in JS fails", () => assert.equal(js('const c = "#19191d";').length, 1));
test("element.style colour write in JS fails", () => assert.equal(js("el.style.color = x;").length, 1));
test("element.style geometry write passes", () =>
  assert.deepEqual(js("el.style.left = `${x}px`; el.style.flexBasis = '50%'; el.style.setProperty('--w', w);"), []));
test("style.setProperty on a non-custom property fails", () => assert.equal(js("el.style.setProperty('color', c)").length, 1));
test("inline style attribute in HTML fails", () => assert.equal(css('<div style="color:red">', "public/index.html").length, 1));
```

- [ ] **Step 2:** `node --test test/size-budget.test.mjs test/design-tokens.test.mjs` → FAIL.
- [ ] **Step 3: Implement `scripts/lib/size-budget.mjs`.**

```js
/**
 * @param {{path: string, lines: number}[]} files
 * @param {Record<string, number>} ratchet  files over budget when the gate landed → their line count then
 * @param {number} [limit]
 * @returns {string[]}
 */
export function sizeViolations(files, ratchet, limit = 400) {
  const out = [];
  const seen = new Set();
  for (const { path, lines } of files) {
    seen.add(path);
    const recorded = ratchet[path];
    if (recorded === undefined) {
      if (lines > limit) out.push(`${path}: ${lines} lines > ${limit}. Split it by responsibility (see ARCHITECTURE.md).`);
    } else if (lines <= limit) {
      out.push(`${path}: now ${lines} lines, within budget — remove its entry from scripts/size-budget.json.`);
    } else if (lines > recorded) {
      out.push(`${path}: grew from ${recorded} to ${lines} lines. Over-budget files may only shrink; split instead.`);
    } else if (lines < recorded) {
      out.push(`${path}: shrank to ${lines} lines — lower its entry in scripts/size-budget.json to ${lines}.`);
    }
  }
  for (const path of Object.keys(ratchet)) {
    if (!seen.has(path)) out.push(`${path}: no longer exists — remove its entry from scripts/size-budget.json.`);
  }
  return out;
}
```

- [ ] **Step 4: Implement `scripts/check-size-budget.mjs`.** List files with `git ls-files -z --cached --others --exclude-standard -- '*.mjs' '*.js' '*.cjs' '*.css' '*.html' '*.py' '*.sh' '*.ts'`, exclude `test/fixtures/`, `docs/`, `node_modules/`. Count lines as `text.split("\n").length - (text.endsWith("\n") ? 1 : 0)`. Read `scripts/size-budget.json`. Print each violation, exit 1 if any, else print `size budget: N files OK`. Fail closed: a git error is exit 2 with a message (mirror `check-no-suppressions.sh`).
- [ ] **Step 5: Seed `scripts/size-budget.json`** with every file currently over 400 lines at its exact current count (expected at least: `public/config-dialog.js`, `launcher.mjs`, `cw_feed.mjs`, `server.mjs`, `test/launcher.integration.test.mjs`; check with the script). Sorted keys, 2-space JSON.
- [ ] **Step 6: Implement `scripts/lib/design-tokens.mjs`.** Rules:
  - Skip `public/styles/tokens.css`. Scope: `public/**/*.css`, `public/**/*.js`, `public/index.html`.
  - CSS (and `<style>` content inside HTML, which should no longer exist): strip `/* … */` comments; for each innermost `{…}` block, split declarations on `;`, split each at the first `:` into prop/value; on the **value** flag `#[0-9a-fA-F]{3,8}\b`, `\b(rgba?|hsla?)\(`, `\b(white|black)\b`; when prop is `font-size` or `font`, flag `\b\d+(\.\d+)?px\b`; when prop is `z-index`, flag `^\s*-?\d+\s*$`.
  - JS: flag string literals matching `["'\`]#[0-9a-fA-F]{3,8}["'\`]` or containing `rgb(`/`rgba(`/`hsl(`; flag `\.style\.([a-zA-Z]+)\s*=` unless the prop is one of `left top right bottom width height maxWidth maxHeight minWidth minHeight transform flexBasis gridTemplateColumns gridTemplateRows`; flag `\.style\.setProperty\(\s*["'\`](?!--)`.
  - HTML: flag any `style="` attribute.
  - Each violation: `${path}:${line}: ${what} — use a token from public/styles/tokens.css (add one there if no role fits).`
- [ ] **Step 7: Implement `scripts/check-design-tokens.mjs`** (CLI: same git listing pattern, scope above, exit 1 on violations).
- [ ] **Step 8:** Tests → PASS. Run both CLIs on the tree; fix any real violations Task 1/2 missed (move values into tokens).
- [ ] **Step 9: Wire into the gate** — in `scripts/ci-local.sh` after the suppression step:

```bash
run "size budget (<=400 lines, shrink-only ratchet)" node scripts/check-size-budget.mjs
run "design tokens (raw values only in tokens.css)" node scripts/check-design-tokens.mjs
```

  Extend `test/gate-scripts.test.mjs` only if it asserts the exact step list (read it).
- [ ] **Step 10:** `scripts/ci-local.sh` → `GATE PASSED`.
- [ ] **Step 11: Commit** — `git commit -m "Gate: 400-line size budget with shrink-only ratchet, and raw design values only in tokens.css"`

### Task 4: Hermetic Electron end-to-end suite with accessibility scan

**Files:**
- Modify: `package.json` (devDependencies `"playwright-core": "1.64.1"`, `"axe-core": "4.14.0"`; script `"test:e2e": "node --test --test-concurrency=1 test/e2e/*.e2e.mjs"`), `pnpm-lock.yaml`
- Modify: `main.mjs` (honour `COCKPIT_USER_DATA`: `app.setPath("userData", …)` before `ready`)
- Modify: `scripts/ci-local.sh` (new step after "tests"), `.gitignore` (`test-results/`)
- Create: `test/e2e/harness.mjs`, `test/e2e/axe.mjs`, `test/e2e/axe-allowlist.json`, `test/e2e/boot.e2e.mjs`

**Interfaces:**
- Produces (`test/e2e/harness.mjs`):
  - `async function launchCockpit(opts?: {launchers?: object[], servers?: object[], workspaceDirs?: string[]}) → {app, page, root, tmuxSocket, shot(name): Promise<string>, close(): Promise<void>}`
    - creates a temp dir with `workspace/` (+ `workspaceDirs` subdirs), `config.json` (root = that workspace; default launchers: one `{"id":"sh","label":"Shell","command":["sh"]}` unless overridden), `servers.json`, `userData/`
    - display: if `Xvfb` is on PATH start `Xvfb :<free> -screen 0 1280x800x24 -nolisten tcp` and set `DISPLAY` to it with `WAYLAND_DISPLAY` removed; else use the existing `DISPLAY`/`WAYLAND_DISPLAY`; else throw `"e2e needs Xvfb (install xorg-x11-server-Xvfb / xvfb) or a display"`
    - env: `COCKPIT_DESKTOP_PORT=0`, `COCKPIT_CONFIG`, `COCKPIT_SERVER_CONFIG`, `COCKPIT_TMUX_SOCKET=cockpit-e2e-<pid>-<rand>`, `COCKPIT_USER_DATA`, `LANG=C` (proves the tmux `-u` rule)
    - `_electron.launch({ args: ["."], cwd: repoRoot, env })` from `playwright-core`; `page = await app.firstWindow()`; wait for `#treelist .noderow`
    - `shot(name)` writes `test-results/<test-file>/<name>.png` and returns the path
    - `close()` closes the app (tolerating an already-quit app), `tmux -u -L <sock> kill-server` (ignore "no server"), kills Xvfb, removes the temp dir
  - `async function pressInTerminal(page, keys: string)` — clicks into the focused pane's `.xterm` and sends `page.keyboard.press(keys)`
- Produces (`test/e2e/axe.mjs`): `async function assertAccessible(page, label: string)` — injects `node_modules/axe-core/axe.min.js` via `page.addScriptTag({ path })`, runs `axe.run(document, { runOnly: ["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"] })`, keeps `serious`/`critical` violations, removes any whose `{label, id, target}` is listed in `axe-allowlist.json`, fails listing the rest (rule id, help, first 3 targets). Also fails if an allowlist entry for this label **no longer occurs** ("remove stale allowlist entry") — the allowlist is a shrink-only ratchet.

- [ ] **Step 1:** `pnpm add -D --save-exact playwright-core@1.64.1 axe-core@4.14.0`. If pnpm refuses on release age, stop and report (do not lower the rule).
- [ ] **Step 2: Write the boot test** — `test/e2e/boot.e2e.mjs`:

```js
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { launchCockpit } from "./harness.mjs";

let c;
before(async () => { c = await launchCockpit({ workspaceDirs: ["alpha", "beta"] }); });
after(async () => { await c?.close(); });

test("boots hermetically: tree shows the temp workspace, not the operator's", async () => {
  const names = await c.page.locator("#treelist .nname").allTextContents();
  assert.ok(names.includes("alpha") && names.includes("beta"), names.join(","));
  await c.shot("boot");
});
test("main window has no serious accessibility violations", async () => {
  await assertAccessible(c.page, "main");
});
test("config editor opens, is accessible, and Esc returns focus to the gear", async () => {
  await c.page.locator("#treeconfig").click();
  await c.page.getByRole("dialog").waitFor();
  await c.shot("config-editor");
  await assertAccessible(c.page, "config-editor");
  await c.page.keyboard.press("Escape");
  assert.equal(await c.page.evaluate(() => document.activeElement?.id), "treeconfig");
});
test("launching a shell opens a tab with a live terminal", async () => {
  await c.page.locator("#treelist .noderow", { hasText: "alpha" }).locator(".node").dblclick();
  await c.page.locator("#tabs .tab").first().waitFor();
  await c.page.locator(".pane .xterm").first().waitFor();
  await c.shot("terminal");
});
```

- [ ] **Step 3:** `pnpm test:e2e` → FAIL (harness missing).
- [ ] **Step 4: Implement** `harness.mjs`, `axe.mjs`, the `COCKPIT_USER_DATA` hook in `main.mjs`. Seed `axe-allowlist.json` with exactly the violations the current UI produces (`[{ "label": "...", "id": "...", "target": "..." }]`), so the suite is green *and* every pre-existing problem is recorded for Task 10.
- [ ] **Step 5:** `pnpm test:e2e` → PASS. Read the PNGs in `test-results/` and confirm they show the temp workspace (`alpha`, `beta`) and nothing from the operator's real workspace.
- [ ] **Step 6: Gate** — `scripts/ci-local.sh`: add after the "tests" step `run "e2e: electron flows + axe (hermetic)" pnpm test:e2e`. The harness already fails loudly without a display/Xvfb; the gate must not skip e2e.
- [ ] **Step 7:** `scripts/ci-local.sh` → `GATE PASSED`. Confirm `tmux -L cw-cockpit ls` output is unchanged by the run (operator's sessions untouched) and no `cockpit-e2e-*` tmux servers survive (`ls /tmp/tmux-$(id -u)/`).
- [ ] **Step 8: Commit** — `git commit -m "Gate: hermetic Electron end-to-end suite with axe accessibility scan and screenshots"`

### Task 5: Agent contract — ARCHITECTURE, UX-CONVENTIONS, ui-change skill, ux-reviewer agent

**Files:**
- Create: `ARCHITECTURE.md`, `UX-CONVENTIONS.md`, `.claude/skills/ui-change/SKILL.md`, `.claude/agents/ux-reviewer.md`
- Modify: `AGENTS.md`, `CLAUDE.md`, `README.md` (dev section: `pnpm test:e2e` and where screenshots land; document only what exists now — Tasks 6–9 update README for their own features)

**Interfaces:**
- Produces: the documents later tasks' implementers are told to follow.

- [ ] **Step 1: `ARCHITECTURE.md`** — the module map as it exists after Task 2 (read the tree, don't copy the plan), the dependency direction rule, where new code goes (pure logic → `lib/` + node unit test; DOM feature → `features/<name>.js` + `styles/<name>.css` + e2e flow; key binding → `lib/shortcuts.js` only; raw value → `tokens.css` only), the gates and what each one protects, and **"Adding a feature, end to end"**: a numbered recipe (read DESIGN.md + UX-CONVENTIONS.md → find the reusable component/token → write the e2e flow first → implement in a new module → `pnpm test:e2e` and read the screenshots → `scripts/ci-local.sh`).
- [ ] **Step 2: `UX-CONVENTIONS.md`** — the "UX conventions" section of the spec, verbatim, plus: a short "how to extend this list" note (new convention = add it here + an e2e test), and a "Known gaps" list with any convention not yet implemented, each tagged with the task/issue that delivers it. Update the list as Tasks 6–10 land (each of those tasks removes its own gap line).
- [ ] **Step 3: `.claude/skills/ui-change/SKILL.md`** — frontmatter `name: ui-change`, description triggering on any change to `public/`, interface layout/styling/keyboard behaviour, or "add a feature to the cockpit". Body: the change loop (orient with ARCHITECTURE/DESIGN/UX-CONVENTIONS → reuse before inventing → e2e first → implement → run `pnpm test:e2e`, **Read every changed screenshot** and describe what you see → `scripts/ci-local.sh` → report what was verified and what wasn't, per AGENTS.md). Include the "do not" list: no raw values outside tokens, no new key handling outside the registry, no files over budget, no allowlist additions to axe without operator approval.
- [ ] **Step 4: `.claude/agents/ux-reviewer.md`** — a read-only reviewer (tools: Read, Grep, Glob, Bash; model: sonnet) that reviews a diff against DESIGN.md's checklist and UX-CONVENTIONS.md, runs `pnpm test:e2e`, Reads the screenshots, and reports blocking vs optional findings in the format DESIGN.md's "In reviews" paragraph specifies.
- [ ] **Step 5: Pointers** — `AGENTS.md`: add ARCHITECTURE.md, UX-CONVENTIONS.md and the ui-change skill path as required reading for interface work (Codex/GPT sessions read AGENTS.md, so the skill's checklist must be readable as a plain file). `CLAUDE.md`: add the two new gates and the e2e step to "Quality Gates"; add "Things that bite" entries for the `/m/<token>/` route and `COCKPIT_USER_DATA`.
- [ ] **Step 6:** `scripts/ci-local.sh` → `GATE PASSED`.
- [ ] **Step 7: Commit** — `git commit -m "Document the architecture, UX conventions and the UI change loop for agents"`

### Task 6: Shortcut registry, keyboard dispatcher, Ctrl+Tab, Ctrl+Q, restart

Follow `.claude/skills/ui-change/SKILL.md`.

**Files:**
- Create: `public/lib/shortcuts.js`, `public/lib/tab-order.js` (cycling part), `public/features/keyboard.js`
- Modify: `desktop-menu.mjs` (build accelerators from the registry), `main.mjs` + `desktop-preload.cjs` (IPC for quit / relaunch / zoom / devtools / window actions), the module that creates xterm instances (custom key handler), `public/features/tabs.js` (expose next/prev/goto), README shortcut list, `UX-CONVENTIONS.md` gaps
- Test: `test/shortcuts.test.mjs`, `test/tab-order.test.mjs`, `test/desktop-menu.test.mjs` (update), `test/e2e/keyboard.e2e.mjs`

**Interfaces:**
- Produces (`public/lib/shortcuts.js`, pure data + helpers, no DOM):
  ```js
  /** @typedef {{id: string, label: string, menu: "File"|"Edit"|"View"|"Terminal"|"Window"|"Help"|null,
   *   keys: {linux: string, mac: string}, // Electron accelerator syntax, e.g. "Control+Tab", "Command+Q"
   *   scope: "app"|"main"}               // "main" = handled in the Electron main process (quit, relaunch, zoom, devtools)
   * } Shortcut */
  export const SHORTCUTS = /** @type {Shortcut[]} */ ([ /* every binding in the spec's UX conventions */ ]);
  export function matchShortcut(event /* {key, code, ctrlKey, shiftKey, altKey, metaKey} */, platform) → Shortcut|null
  export function acceleratorLabel(shortcut, platform) → string   // for help text
  export const PROTECTED_TERMINAL_KEYS  // predicate data per the spec's "Protected terminal keys"
  export function violatesProtectedKeys(shortcut) → boolean
  ```
- Produces (`public/lib/tab-order.js`): `nextIndex(count, current, delta) → number` (wraps), `gotoIndex(count, n) → number|null` (1–8 = n-1, 9 = last).
- Produces (`public/features/tabs.js`): `cycleTab(delta, {cycling: boolean})`, `gotoTab(n)` — Task 7 extends these for focus mode.
- Produces (preload, `window.CockpitDesktop`): `{ popupMenu(name, x, y), appAction(id), windowAction("minimize"|"toggle-maximize"|"close"), onWindowState(cb) }` — replaces today's `CockpitDesktopMenu`. Main-side handlers validate `event.sender === win.webContents` and that `id` is a registry id with `scope: "main"`.

Behaviour contract:
- One keydown listener, capture phase, on `window`, in `keyboard.js`: `matchShortcut` → `preventDefault()` + `stopPropagation()` → run the action (`scope:"main"` → `CockpitDesktop.appAction(id)`; in the phone/LAN browser where `CockpitDesktop` is absent, `main`-scope shortcuts are no-ops and `Ctrl+Tab` etc. are left to the browser).
- xterm: `attachCustomKeyEventHandler` returns `false` for any event `matchShortcut` recognises (so xterm neither consumes nor cancels it) — this is the root-cause fix for Ctrl+Q / Ctrl+Tab being swallowed. Keep the existing Ctrl+Shift+C copy behaviour by moving copy into the registry.
- Electron menu: items built from the registry with the accelerator shown; set `registerAccelerator: false` on Linux/Windows so exactly one path (the page dispatcher) fires per keypress; on macOS keep native registration for Cmd shortcuts and make the page dispatcher ignore `metaKey` bindings that the menu owns. Exactly one action per keypress on each platform — assert it in e2e on Linux.
- Help → Keyboard Shortcuts text generated from the registry (replace the hand-written string in `main.mjs`).
- Restart: `Ctrl+Alt+R` → main: `app.relaunch(); app.quit()`; menu item File → "Restart Cockpit".

- [ ] **Step 1: Unit tests** — `test/shortcuts.test.mjs`: (a) no two shortcuts share keys on the same platform; (b) none `violatesProtectedKeys` except the explicitly allowed Ctrl+Q; (c) every spec binding is present by id: `next-tab` (Control+Tab), `previous-tab` (Control+Shift+Tab), `next-tab-alt` (Control+PageDown), `previous-tab-alt` (Control+PageUp), `goto-tab-1`…`goto-tab-8`, `goto-last-tab` (Control+9), `new-tab`, `close-tab`, `quit` (Control+Q), `restart` (Control+Alt+R), `zoom-in` (Control+=), `zoom-out` (Control+-), `zoom-reset` (Control+0), `edit-launchers` (Control+,), plus every command that exists in today's `desktop-menu.mjs`; (d) `matchShortcut({key:"Tab", ctrlKey:true, shiftKey:false, altKey:false, metaKey:false}, "linux").id === "next-tab"`; (e) `matchShortcut` of plain `q`/Ctrl+C/Ctrl+W/Alt+x returns null. `test/tab-order.test.mjs`: `nextIndex(3,2,1)===0`, `nextIndex(3,0,-1)===2`, `gotoIndex(3,9)===2`, `gotoIndex(3,5)===null`, `gotoIndex(0,1)===null`. `test/desktop-menu.test.mjs`: menu accelerators equal the registry's for the platform.
- [ ] **Step 2: E2E** — `test/e2e/keyboard.e2e.mjs` (launch two shell tabs in different workspace dirs first):
  - focus terminal 1, `Control+Tab` → active tab is tab 2 **and** the terminal did not receive a byte (check tmux pane content via `tmux -u -L <sock> capture-pane -p` has no `^I`/garbage);
  - `Control+Shift+Tab` back; `Control+PageDown`; `Control+9` → last tab; `Control+1` → first;
  - focus terminal, type `echo ok` + Enter → `capture-pane` shows `ok` (normal keys still reach the terminal);
  - focus terminal, `Control+q` → the Electron app emits `close` within 5 s (this test runs last; it gets its own `launchCockpit` instance).
- [ ] **Step 3:** Run unit + e2e → FAIL.
- [ ] **Step 4: Implement** per the contract.
- [ ] **Step 5:** Tests → PASS; read the screenshots.
- [ ] **Step 6:** Update README shortcut section + `UX-CONVENTIONS.md` Known gaps; `scripts/ci-local.sh` → PASS.
- [ ] **Step 7: Commit** — `git commit -m "One shortcut registry for menu, page and terminal; Ctrl+Tab, Ctrl+1-9, Ctrl+Q and restart work while a terminal has focus"`

### Task 7: Tab strip overflow + focus mode with settle

Follow `.claude/skills/ui-change/SKILL.md`.

**Files:**
- Modify: `public/features/tabs.js` (split into `tabs.js` + `tab-groups.js` if it would exceed budget), `public/styles/tabs.css`, `public/index.html` (overflow arrow buttons), `public/lib/tab-order.js` (settle state machine)
- Test: `test/tab-order.test.mjs` (extend), `test/e2e/tabs.e2e.mjs`

**Interfaces:**
- Consumes: `cycleTab(delta, {cycling})`, `gotoTab(n)` from Task 6; the keyboard dispatcher must call `settleTabs()` on Ctrl `keyup` after a cycle.
- Produces (`public/lib/tab-order.js`, pure):
  ```js
  // focus-mode state machine; time is injected for tests
  export function createFocusMode({ settleMs = 400, now = () => Date.now() } = {})
    → { onSwitch(workspace, {cycling: boolean}) → Plan, onCycleEnd() → Plan, onIdle() → Plan,
        onManualToggle(workspace, open: boolean) }
  // Plan = { unfold: string[], fold: string[], scheduleIdleIn: number|null }
  ```
  Rules (from the spec): during a cycle → `unfold:[target]`, `fold:[]`; on cycle end, or idle after a non-cycling switch, if the settled workspace differs from the previously settled one → `unfold:[settled]`, `fold:` every other open group; same workspace → empty plan. Manual toggles are recorded and respected until the next settle into a different workspace.

Behaviour:
- `#tabs` scrollbar hidden (`scrollbar-width: none` + `::-webkit-scrollbar{display:none}`); `‹` / `›` buttons flank the strip, rendered only while `scrollWidth > clientWidth`, disabled at the respective end, ≥24×24 targets with accessible names "Scroll tabs left/right"; click scrolls by ~80% of the visible width (smooth unless `prefers-reduced-motion`). Vertical wheel over the strip scrolls it horizontally. Activating a tab calls `scrollIntoView({inline:"nearest", block:"nearest"})`. Update on resize (`ResizeObserver`) and tab add/remove.
- Middle-click (`auxclick`, button 1) on a tab closes (detaches) it, same as its close button.
- Focus mode wired via `createFocusMode`; folded state continues to persist in `cockpit.tabgroups.collapsed`.

- [ ] **Step 1: Unit tests** for `createFocusMode` (inject `now`): cycling A→B→C emits only unfolds, never folds; `onCycleEnd` at C (from A) folds A and B; idle after a click switch to B folds others; switching within the same workspace emits nothing; a manually unfolded group stays open across a same-workspace switch and folds on the next cross-workspace settle.
- [ ] **Step 2: E2E** `test/e2e/tabs.e2e.mjs`: open enough shell tabs (e.g. 12 across 3 workspace dirs, window 1280 wide) to overflow; assert arrows visible, left disabled at start; click right → `scrollLeft` increased; wheel → scrolls; `Control+9` → last tab visible within the strip's rect; middle-click a tab → tab count −1; hold Control, press Tab ×3 across workspaces → no group gets `.collapsed` while Control is held; release Control → only the active workspace's group is expanded. Screenshot each state.
- [ ] **Step 3:** FAIL → **Step 4:** implement → **Step 5:** PASS + read screenshots.
- [ ] **Step 6:** `UX-CONVENTIONS.md` gaps; `scripts/ci-local.sh` → PASS.
- [ ] **Step 7: Commit** — `git commit -m "Tab strip: overflow arrows, wheel scrolling, middle-click close, and focus mode that settles after Ctrl+Tab"`

### Task 8: App-drawn window controls; focus indicator off the terminal

Follow `.claude/skills/ui-change/SKILL.md`.

**Files:**
- Modify: `main.mjs` (Linux/Windows: `titleBarStyle: "hidden"` **without** `titleBarOverlay`; macOS: `titleBarStyle: "hiddenInset"`; IPC for window actions + `maximize`/`unmaximize` → `onWindowState`; remove the hard-coded overlay colours), `desktop-preload.cjs`, `public/features/desktop-chrome.js`, `public/index.html` (window buttons in the menubar row), `public/styles/desktop-chrome.css`, `public/styles/panes.css`
- Test: `test/e2e/chrome.e2e.mjs`

Behaviour:
- Right end of `#desktopmenubar`: Minimize, Maximize/Restore (label and glyph follow window state), Close — `<button>`s with accessible names, ≥ the row height × 46px wide, `-webkit-app-region: no-drag`, styled from tokens; Close hover uses `--bad` with `--on-accent` text; visible focus ring. Hidden on macOS (native traffic lights; leave left padding for them) and in the browser/phone UI.
- Double-click on the drag region toggles maximize (Electron does this natively for `app-region: drag` on Linux/Windows — verify; implement via IPC only if it doesn't).
- Pane focus indicator: remove the inset `box-shadow` from `.pane.focused`; indicate focus with the pane header (accent bottom border/background already present) plus the outer border colour only. The xterm host must not be overlapped: its bounding rect must lie fully inside the pane's content box in both states.

- [ ] **Step 1: E2E** `test/e2e/chrome.e2e.mjs`: buttons exist with names "Minimize", "Maximize" and "Close"; clicking Maximize → `app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isMaximized())` true and the button's name becomes "Restore"; with a focused pane, `.pane.focused .xterm-screen` bottom ≤ the pane's inner bottom (`getBoundingClientRect` minus border) and the computed `box-shadow` of `.pane.focused` is `none`; Close → app emits `close`. Screenshot focused pane + title row (note: `capturePage` excludes native chrome, so app-drawn buttons now appear in screenshots — confirm visually).
- [ ] **Step 2:** FAIL → **Step 3:** implement → **Step 4:** PASS + read screenshots.
- [ ] **Step 5:** `UX-CONVENTIONS.md` gaps; `scripts/ci-local.sh` → PASS.
- [ ] **Step 6: Commit** — `git commit -m "Draw window controls in the app's own style; move the pane focus indicator off the terminal's last row"`

### Task 9: Config editor — list + detail

Follow `.claude/skills/ui-change/SKILL.md`. Use the `frontend-design` skill for visual hierarchy, within the existing industrial theme (square corners, hard rules, tokens only).

**Files:**
- Replace: `public/config-dialog.js` → `public/features/config-editor/{index,list,detail,fields,state}.js` (each ≤400 lines); remove `public/config-dialog.js` and its `scripts/size-budget.json` entry
- Create: `public/styles/config-editor.css`
- Modify: `public/index.html` (dialog markup if any lives there), `public/app.js` (wire), server only if an API gap appears (`config-editor.mjs`, `server-config.mjs` own validation and save — reuse, don't duplicate)
- Test: `test/e2e/config-editor.e2e.mjs`; extend `test/config-editor.test.mjs` only for server-side changes

**Interfaces:**
- Consumes: existing endpoints `/api/config` and `/api/server-config` (GET returns config + schema; POST validates/saves — read `config-editor.mjs` and the current dialog for exact payloads), events `cockpit:config-saved` / `cockpit:server-config-saved`, desktop actions `edit-launchers` / `edit-servers`.
- Produces: `openConfigEditor({mode: "launchers"|"servers", returnFocus: HTMLElement})`.

Behaviour (spec "Config editor — list + detail"):
- Dialog (`<dialog>` with `aria-labelledby`), two columns ≥ 720px wide, stacked (list then detail with a Back button) below that.
- List: each item shows name + program; default launcher has a ★ and "default" text; selection via click or ↑/↓ (roving tabindex, `role="listbox"`/`option` with `aria-selected`); Alt+↑/↓ and Move up/down buttons reorder; header buttons Add (menu: blank + the existing example presets), Duplicate, Remove (Remove asks inline confirmation; can't remove the last launcher; removing the default reassigns default with a visible notice). Workspace root + default launcher selector live in a "General" item at the top of the list.
- Detail: Name; Command as program + argument rows (add/remove/reorder rows); "Will run:" line in mono showing the argv exactly as it will execute (quoted where needed); "Advanced" `<details>` with environment variables and any other schema fields not in the main form. Field errors from validation render under the field (`aria-describedby`) and the footer shows "N problems".
- Footer: Save (disabled when clean or invalid), Revert, Close. Unsaved indicator in the title. Close/Esc with unsaved changes → confirm "Discard changes?" (Discard / Keep editing). Focus returns to the invoker on close.
- Servers mode is the same component with the servers schema.

- [ ] **Step 1: E2E** `test/e2e/config-editor.e2e.mjs`: open via the gear; list shows the harness's launchers with the default starred; select an item → detail shows its fields; change Name → title shows unsaved, Save enabled; add an argument → "Will run:" updates; Revert → clean; make Command empty → field error + Save disabled; fix, Save → `config.json` on disk contains the change and the tree's ⋯ menu shows the new name; Alt+↓ reorders and persists; Esc with unsaved → confirm appears; axe clean (`assertAccessible(page, "config-editor")`) in list view and with Advanced open; at 600px window width the stacked layout works (`app.evaluate` → `win.setSize(600, 800)`). Screenshot: list, detail, error, advanced, narrow, servers mode.
- [ ] **Step 2:** FAIL → **Step 3:** implement → **Step 4:** PASS + read every screenshot.
- [ ] **Step 5:** Update the boot e2e's config-editor test if selectors changed; remove now-obsolete allowlist entries; `UX-CONVENTIONS.md`/README; `scripts/ci-local.sh` → PASS.
- [ ] **Step 6: Commit** — `git commit -m "Rebuild the config editor as a list + detail view with a live command preview and guarded discard"`

### Task 10: Accessibility + consistency sweep (empty the ratchets you can)

Follow `.claude/skills/ui-change/SKILL.md`.

**Files:** whatever the findings touch; `test/e2e/axe-allowlist.json` (target: `[]`).

- [ ] **Step 1:** Run `pnpm test:e2e`; list every allowlisted axe violation. Walk DESIGN.md's checklist against the running app (screenshots + keyboard-only pass: Tab through sidebar, tab strip, panes, servers drawer, menus, config editor; check visible focus everywhere, 24×24 targets, contrast of `--muted`/status colours on both themes, `aria-expanded`/`aria-selected` correctness, focus restoration after menus/dialogs).
- [ ] **Step 2:** For each finding: add/extend an e2e assertion (or axe coverage of that state) that fails, fix it using tokens/shared components, confirm it passes. Remove the allowlist entry as each is fixed.
- [ ] **Step 3:** Consistency pass: identical controls look and behave identically (all icon buttons share one component class; all menus share one; all dialogs share one; all status labels use one vocabulary). Consolidate duplicates into shared classes in the component stylesheets.
- [ ] **Step 4:** Anything not fixable in this wave stays in the allowlist **only** with a GitHub issue filed (`gh issue create`, label `accessibility`) and the issue number added to the entry as `"issue": N`; list them in `UX-CONVENTIONS.md` Known gaps.
- [ ] **Step 5:** `scripts/ci-local.sh` → PASS.
- [ ] **Step 6: Commit** — `git commit -m "Accessibility and consistency sweep: fix axe and keyboard findings, unify shared controls"`

---

## Self-review (author)

- Spec coverage: harness gates (T3, T4), module layout (T1, T2), registry (T6), e2e + axe (T4), agent guidance (T5), each UX convention (T6 keyboard, T7 tabs, T8 chrome + panes, T10 general), config editor (T9), defects 1–7 (T7, T7, T8, T8, T6, T9, T6). D-12 (T1), D-13 (T4).
- Out of scope (spec): preview pane, phone layout, message box, strict typing of `public/`.
- Names consistent across tasks: `launchCockpit`, `assertAccessible`, `matchShortcut`, `SHORTCUTS`, `cycleTab`, `gotoTab`, `settleTabs`, `createFocusMode`, `CockpitDesktop`, `openConfigEditor`, `COCKPIT_USER_DATA`.
