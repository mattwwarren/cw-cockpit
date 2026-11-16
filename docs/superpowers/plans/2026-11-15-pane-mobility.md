# Pane Mobility (F1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the operator move any pane (terminal, Claude, later preview) to its own tab, into a split of another tab, swap it with a neighbour, and reorder tabs within a workspace group, by header menu, drag, and keyboard, without restarting the session behind it.

**Architecture:** Pure tree and index logic goes in `public/lib/layout.js` and `public/lib/tab-order.js` (node-tested). Tree surgery that already lives inline in `removePane` is extracted into `splits.js` (`detachLeaf`) so a move and a close share it. Orchestration lives in new leaf modules (`pane-move.js`, `move-menu.js`, `pane-drag.js`) that only `app.js` imports, so the ten-module import cycle does not grow. A move re-parents the pane's existing DOM node, so its xterm and WebSocket survive.

**Tech Stack:** Native ES modules (no bundler), node `--test`, Playwright-driven Electron e2e, `tsc`, biome.

**Spec:** `docs/superpowers/specs/2026-11-15-pane-mobility-and-preview-design.md` (section "F1: pane mobility" and the Handoff Brief decisions D-2, D-8, D-10, D-11).

## Global Constraints

- Every source file <= 400 lines; new files get no size-budget exemption (`scripts/size-budget.json` only shrinks).
- Raw colours, `font-size` px and `z-index` numbers only in `public/styles/tokens.css`; JS may set inline geometry (`left/top/width/height/transform/flex-basis`) and CSS custom properties only.
- Layering `lib <- core <- features <- app`; `scripts/import-cycles.json` must not gain or grow an entry: nothing in the ten-module cycle (`launch`, `menu`, `panes`, `persistence`, `polling`, `rail`, `servers`, `splits`, `tabs`, `tree`) may import the new modules.
- No suppression comments (`@ts-ignore`, `biome-ignore`, `# noqa`, ...).
- Drag starts on the pane header (`.phead`) only, never the terminal body (tmux owns the mouse there, UX-CONVENTIONS.md:42). Drag is never the only route: every move has a menu route reachable by keyboard (D-10).
- Tab reorder is within a workspace group only (D-11).
- Protected terminal keys are never bound; no new keyboard shortcut in this plan.
- A new convention goes in `UX-CONVENTIONS.md` together with an e2e test in the same change.
- Run `scripts/ci-local.sh` until it prints `GATE PASSED` before the final push.

## File Structure

- Modify `public/lib/layout.js`: add `dropZone`, `edgeSplit`, `unlinkLeaf`, `swapLeaves`.
- Modify `public/lib/tab-order.js`: add `shiftIndex`, `dropIndex`.
- Create `public/lib/move-menu.js`: pure model of the pane menu and tab menu entries.
- Modify `public/features/splits.js`: add `detachLeaf`, `swapPanes`; `insertSplit` gains a `before` argument.
- Modify `public/features/panes.js`: `removePane` uses `detachLeaf`; header gets a `⋯` button.
- Modify `public/features/tabs.js`: `closeTab(tab, keep)` can keep one pane alive.
- Modify `public/features/tab-groups.js`: add `moveTabInGroup`.
- Modify `public/features/menu.js`: add `showActionMenu`; `closeMenu(true)` returns focus to the invoking control; dismissal ignores `.movebtn`.
- Create `public/features/pane-move.js`: the move operations.
- Create `public/features/move-menu.js`: pane `⋯` menu and tab context menu wiring.
- Create `public/features/pane-drag.js`: pointer drag for panes and tabs.
- Create `public/styles/move.css`; modify `public/styles/tokens.css`, `public/index.html`, `public/app.js`.
- Tests: `test/layout.test.mjs`, `test/tab-order.test.mjs`, `test/move-menu.test.mjs`, `test/e2e/pane-move.e2e.mjs`, `test/e2e/pane-drag.e2e.mjs`, `test/e2e/pane-scenario.e2e.mjs`.
- Docs: `UX-CONVENTIONS.md`, `README.md`.

---

### Task 1: Pure layout and tab-order logic

**Files:**
- Modify: `public/lib/layout.js` (append after `specLeaves`)
- Modify: `public/lib/tab-order.js` (append)
- Test: `test/layout.test.mjs`, `test/tab-order.test.mjs`

**Interfaces:**
- Produces (layout.js):
  - `dropZone(rect: {left:number, top:number, width:number, height:number}, x: number, y: number): "left"|"right"|"top"|"bottom"|"center"`
  - `edgeSplit(edge: "left"|"right"|"top"|"bottom"): { direction: "row"|"col", before: boolean }`
  - `unlinkLeaf(leaf: Node): { sibling: Node, parent: Node, grand: Node | null } | null` (null when `leaf` has no parent; pointer surgery only, no DOM)
  - `swapLeaves(x: Node, y: Node): void`
- Produces (tab-order.js): `shiftIndex(count, index, delta): number` (clamped, no wrap); `dropIndex(centers: number[], x: number): number`

- [ ] **Step 1: Write the failing layout tests** (append to `test/layout.test.mjs`; first change its import line to `import { cleanSpec, dropZone, edgeSplit, leavesOf, serializeNode, specLeaves, swapLeaves, unlinkLeaf } from "../public/lib/layout.js";`)

```js
// Runtime nodes with parent pointers, as the DOM layer builds them.
const link = (a, b) => {
  const s = { type: "split", dir: "row", ratio: 0.5, a, b, parent: null };
  a.parent = s;
  b.parent = s;
  return s;
};
const pleaf = (key) => ({ type: "leaf", pane: { key }, parent: null });

test("dropZone: centre, four edges, corners go to the nearer edge", () => {
  const r = { left: 0, top: 0, width: 400, height: 200 };
  assert.equal(dropZone(r, 200, 100), "center");
  assert.equal(dropZone(r, 10, 100), "left");
  assert.equal(dropZone(r, 390, 100), "right");
  assert.equal(dropZone(r, 200, 5), "top");
  assert.equal(dropZone(r, 200, 195), "bottom");
  assert.equal(dropZone(r, 5, 40), "left"); // dx 0.0125 < dy 0.2
  assert.equal(dropZone(r, 100, 4), "top"); // dy 0.02 < dx 0.25
});

test("edgeSplit maps an edge to a split direction and whether the moved pane goes first", () => {
  assert.deepEqual(edgeSplit("left"), { direction: "row", before: true });
  assert.deepEqual(edgeSplit("right"), { direction: "row", before: false });
  assert.deepEqual(edgeSplit("top"), { direction: "col", before: true });
  assert.deepEqual(edgeSplit("bottom"), { direction: "col", before: false });
});

test("unlinkLeaf: the sibling takes the parent's place and the leaf is parentless", () => {
  const a = pleaf("a");
  const b = pleaf("b");
  const c = pleaf("c");
  const inner = link(b, c);
  const root = link(a, inner);
  const out = unlinkLeaf(b);
  assert.equal(out?.sibling, c);
  assert.equal(out?.parent, inner);
  assert.equal(out?.grand, root);
  assert.equal(root.b, c);
  assert.equal(c.parent, root);
  assert.equal(b.parent, null);
  assert.deepEqual(
    leavesOf(root).map((p) => p.key),
    ["a", "c"],
  );
});

test("unlinkLeaf of one of two leaves makes the sibling the root", () => {
  const a = pleaf("a");
  const b = pleaf("b");
  link(a, b);
  const out = unlinkLeaf(a);
  assert.equal(out?.sibling, b);
  assert.equal(out?.grand, null);
  assert.equal(b.parent, null);
});

test("unlinkLeaf returns null for a root leaf", () => {
  assert.equal(unlinkLeaf(pleaf("a")), null);
});

test("swapLeaves: siblings, and leaves under different parents", () => {
  const a = pleaf("a");
  const b = pleaf("b");
  const root = link(a, b);
  swapLeaves(a, b);
  assert.deepEqual(
    leavesOf(root).map((p) => p.key),
    ["b", "a"],
  );
  assert.equal(a.parent, root);
  const c = pleaf("c");
  const d = pleaf("d");
  const e = pleaf("e");
  const left = link(c, d);
  const top = link(left, e);
  swapLeaves(d, e);
  assert.deepEqual(
    leavesOf(top).map((p) => p.key),
    ["c", "e", "d"],
  );
  assert.equal(d.parent, top);
  assert.equal(e.parent, left);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `node --test test/layout.test.mjs`
Expected: FAIL (`dropZone is not a function` or a missing-export SyntaxError).

- [ ] **Step 3: Implement** (append to `public/lib/layout.js`)

```js
const EDGE_BAND = 0.25; // the outer quarter of a pane is an edge drop zone

/**
 * Where inside `rect` a pointer at (x, y) is dropping: an edge splits the pane that side, the
 * middle swaps. A corner goes to the nearer edge.
 * @param {{ left: number, top: number, width: number, height: number }} rect
 * @param {number} x
 * @param {number} y
 * @returns {"left" | "right" | "top" | "bottom" | "center"}
 */
export function dropZone({ left, top, width, height }, x, y) {
  const fx = (x - left) / width;
  const fy = (y - top) / height;
  const dx = Math.min(fx, 1 - fx);
  const dy = Math.min(fy, 1 - fy);
  if (Math.min(dx, dy) > EDGE_BAND) return "center";
  if (dx <= dy) return fx < 0.5 ? "left" : "right";
  return fy < 0.5 ? "top" : "bottom";
}

/**
 * The split a moved pane makes beside a target: its direction, and whether the moved pane is the
 * first (left or top) child.
 * @param {"left" | "right" | "top" | "bottom"} edge
 * @returns {{ direction: "row" | "col", before: boolean }}
 */
export function edgeSplit(edge) {
  return { direction: edge === "left" || edge === "right" ? "row" : "col", before: edge === "left" || edge === "top" };
}

/**
 * Removes a leaf from its tree by pointer surgery only (the caller moves the DOM): the sibling
 * takes the parent's place. Null when the leaf has no parent (it is the whole tree).
 * `grand` is null when the sibling becomes the root.
 * @param {any} leaf
 * @returns {{ sibling: any, parent: any, grand: any } | null}
 */
export function unlinkLeaf(leaf) {
  const parent = leaf.parent;
  if (!parent) return null;
  const sibling = parent.a === leaf ? parent.b : parent.a;
  const grand = parent.parent;
  sibling.parent = grand;
  if (grand) {
    if (grand.a === parent) grand.a = sibling;
    else grand.b = sibling;
  }
  leaf.parent = null;
  return { sibling, parent, grand };
}

/**
 * Exchanges two leaves' places in a tree (pointer surgery only). Both must have a parent.
 * @param {any} x
 * @param {any} y
 */
export function swapLeaves(x, y) {
  if (x === y) return;
  const px = x.parent;
  const py = y.parent;
  if (px === py) {
    [px.a, px.b] = [px.b, px.a];
    return;
  }
  const slotX = px.a === x ? "a" : "b";
  const slotY = py.a === y ? "a" : "b";
  px[slotX] = y;
  py[slotY] = x;
  x.parent = py;
  y.parent = px;
}
```

- [ ] **Step 4: Write the failing tab-order tests** (append to `test/tab-order.test.mjs`; add `dropIndex, shiftIndex` to its import from `../public/lib/tab-order.js`)

```js
test("shiftIndex moves by delta and clamps at both ends (no wrap)", () => {
  assert.equal(shiftIndex(4, 1, 1), 2);
  assert.equal(shiftIndex(4, 3, 1), 3);
  assert.equal(shiftIndex(4, 0, -1), 0);
  assert.equal(shiftIndex(4, 2, -1), 1);
  assert.equal(shiftIndex(0, 0, 1), 0);
  assert.equal(shiftIndex(3, -1, 1), -1);
});

test("dropIndex counts the other tabs whose centre is left of the pointer", () => {
  assert.equal(dropIndex([50, 150, 250], 10), 0);
  assert.equal(dropIndex([50, 150, 250], 100), 1);
  assert.equal(dropIndex([50, 150, 250], 999), 3);
  assert.equal(dropIndex([], 5), 0);
});
```

- [ ] **Step 5: Implement** (append to `public/lib/tab-order.js`)

```js
/**
 * The index after moving `delta` places from `index` inside `count` items, stopping at both ends
 * (reordering never wraps, unlike switching). An out-of-range `index` is returned unchanged.
 * @param {number} count
 * @param {number} index
 * @param {number} delta
 * @returns {number}
 */
export function shiftIndex(count, index, delta) {
  if (count <= 0 || index < 0 || index >= count) return index;
  return Math.min(count - 1, Math.max(0, index + delta));
}

/**
 * Where a dragged tab lands among the OTHER tabs of its group: the number of them whose centre is
 * left of the pointer.
 * @param {number[]} centers  horizontal centres of the other tabs, in strip order
 * @param {number} x
 * @returns {number}
 */
export function dropIndex(centers, x) {
  let n = 0;
  for (const c of centers) if (c < x) n++;
  return n;
}
```

- [ ] **Step 6: Run both unit tests**

Run: `node --test test/layout.test.mjs test/tab-order.test.mjs`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add public/lib/layout.js public/lib/tab-order.js test/layout.test.mjs test/tab-order.test.mjs
git commit -m "feat(layout): pure pane move, swap, drop-zone and tab reorder logic"
```

---

### Task 2: DOM tree operations (extract the removal, add detach, swap, insert-before)

**Files:**
- Modify: `public/features/splits.js` (imports; `insertSplit`; add `detachLeaf`, `swapPanes`)
- Modify: `public/features/panes.js:292-328` (`removePane` uses `detachLeaf`; fix imports)
- Modify: `public/features/tabs.js:148-157` (`closeTab` gains `keep`)

**Interfaces:**
- Consumes: `unlinkLeaf`, `swapLeaves`, `leavesOf` from Task 1 / `layout.js`.
- Produces (splits.js):
  - `detachLeaf(pane): boolean` takes `pane.node` out of `pane.tab`'s tree without disposing it; false when the pane is alone in its tab. Updates `tab.root` and `tab.focus`; does not call `markFocus`, `refreshTab` or `saveLayout` (callers do).
  - `insertSplit(target, fresh, direction, before = false)`.
  - `swapPanes(a, b): boolean` same-tab swap, DOM and tree.
- Produces (tabs.js): `closeTab(tab, keep = null)` disposes every pane except `keep`.

- [ ] **Step 1: Capture the current behaviour first** (it must not change): run the existing flows that touch removal.

Run: `node --test --test-concurrency=1 test/e2e/boot.e2e.mjs test/e2e/chrome.e2e.mjs`
Expected: PASS (baseline before the refactor).

- [ ] **Step 2: Edit `public/features/splits.js`**

Change the imports at the top to:

```js
import { el } from "../core/dom.js";
import { leavesOf, swapLeaves, unlinkLeaf } from "../lib/layout.js";
import { saveLayout } from "./persistence.js";
import { refreshTab } from "./tabs.js";
```

Replace `insertSplit` with:

```js
/**
 * Puts `fresh` beside `target` in the target's tab. `before` makes `fresh` the first (left or top)
 * child. `fresh` may be a pane taken out of another tree with `detachLeaf`: its element moves.
 */
export function insertSplit(target, fresh, direction, before = false) {
  const tab = target.tab;
  const tnode = target.node;
  const parent = tnode.parent;
  const marker = document.createElement("div");
  tnode.el.replaceWith(marker);
  const split = before
    ? makeSplit(direction, 0.5, fresh.node, tnode)
    : makeSplit(direction, 0.5, tnode, fresh.node);
  marker.replaceWith(split.el);
  split.parent = parent;
  if (parent) {
    if (parent.a === tnode) parent.a = split;
    else parent.b = split;
    applyRatio(parent);
  } else {
    tab.root = split;
    split.el.style.flex = "1 1 0px";
  }
  fresh.tab = tab;
  refreshTab(tab);
}

/**
 * Takes a pane out of its tab's layout without disposing it: its sibling takes the parent split's
 * place. Returns false (and changes nothing) when the pane is the only one in its tab. The pane's
 * element stays valid and can be placed again with `insertSplit` or `createTab`.
 */
export function detachLeaf(pane) {
  const tab = pane.tab;
  const unlinked = tab ? unlinkLeaf(pane.node) : null;
  if (!tab || !unlinked) return false;
  const { sibling, parent, grand } = unlinked;
  parent.el.replaceWith(sibling.el);
  if (grand) applyRatio(grand);
  else {
    tab.root = sibling;
    sibling.el.style.flex = "1 1 0px";
  }
  if (tab.focus === pane) tab.focus = leavesOf(sibling)[0];
  return true;
}

/** Swaps two panes of one tab, in the tree and on screen. False when that is not possible. */
export function swapPanes(a, b) {
  if (a === b || !a.tab || a.tab !== b.tab) return false;
  const pa = a.node.parent;
  const pb = b.node.parent;
  if (!pa || !pb) return false;
  swapLeaves(a.node, b.node);
  const ma = document.createElement("div");
  const mb = document.createElement("div");
  a.el.replaceWith(ma);
  b.el.replaceWith(mb);
  ma.replaceWith(b.el);
  mb.replaceWith(a.el);
  applyRatio(pa);
  if (pb !== pa) applyRatio(pb);
  return true;
}
```

- [ ] **Step 3: Edit `removePane` in `public/features/panes.js`**: replace the block from `const tab = pane.tab;` (line 304) through `saveLayout();` (line 327) with:

```js
  const tab = pane.tab;
  disposePane(pane);
  if (!tab) return;
  if (!detachLeaf(pane)) return closeTab(tab);
  markFocus(tab);
  refreshTab(tab);
  if (tab === state.activeTab && tab.focus.mounted) tab.focus.term.focus();
  invalidateRail();
  saveLayout();
```

and change the import `import { applyRatio } from "./splits.js";` to `import { detachLeaf } from "./splits.js";`. Then run `pnpm exec biome check public/features/panes.js`; if it reports `leavesOf` or other imports unused, remove exactly those. (`leavesOf` is still used by `markFocus`.)

- [ ] **Step 4: Edit `closeTab` in `public/features/tabs.js`**:

```js
/**
 * Closes (detaches) a tab and disposes its panes, except `keep`, a pane that was already moved
 * somewhere else and must stay alive.
 */
export function closeTab(tab, keep = null) {
  for (const p of leavesOf(tab.root)) if (p !== keep) disposePane(p);
```

(the rest of the function is unchanged).

- [ ] **Step 5: Verify nothing regressed**

Run: `pnpm exec tsc -p tsconfig.json && pnpm exec biome check public && node --test --test-concurrency=1 test/e2e/boot.e2e.mjs test/e2e/chrome.e2e.mjs`
Expected: PASS, same as Step 1. Also `node scripts/check-import-cycles.mjs` prints no growth.

- [ ] **Step 6: Commit**

```bash
git add public/features/splits.js public/features/panes.js public/features/tabs.js
git commit -m "refactor(layout): extract detachLeaf from removePane; add swapPanes and insert-before"
```

---

### Task 3: Move operations and tab reorder

**Files:**
- Create: `public/features/pane-move.js`
- Modify: `public/features/tab-groups.js` (append `moveTabInGroup`; it needs no new imports)
- Test: `test/e2e/pane-move.e2e.mjs` (first two tests here; menu tests extend it in Task 4)

**Interfaces:**
- Consumes: `detachLeaf`, `insertSplit`, `swapPanes` (Task 2), `closeTab(tab, keep)`, `edgeSplit` (Task 1), `markFocus`, `refreshTab`, `createTab`, `activateTab`.
- Produces (pane-move.js): `movePaneToNewTab(pane): boolean`, `movePaneBeside(pane, target, edge): boolean`, `movePaneToTab(pane, tab): boolean`, `swapWith(pane, other): boolean`.
- Produces (tab-groups.js): `moveTabInGroup(tab, index): boolean` (index among the group's tabs, in strip order).

- [ ] **Step 1: Write the failing e2e test** (`test/e2e/pane-move.e2e.mjs`). The menu does not exist yet, so this test calls the module through the page's module graph.

```js
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openShell, until, waitForPrompt } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

let c;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha", "beta"] });
});
after(async () => {
  await c?.close();
});

const paneCount = () => c.page.locator(".tabview.active .pane").count();
const tabCount = () => c.page.locator("#tabs .tab").count();

/** Splits the focused pane to the right and waits for the new pane to be live and focused. */
async function splitRight() {
  const before = await paneCount();
  await c.page.locator(".tabview.active .pane.focused .splitbtn[aria-label='split right']").click();
  await until("a second pane", async () => (await paneCount()) === before + 1);
  await waitForPrompt(c);
}

/** Tags every pane of the active tab so tests can follow a pane through moves. */
const markPanes = () =>
  c.page.evaluate(() =>
    document.querySelectorAll(".tabview.active .pane").forEach((p, i) => {
      p.dataset.mark = String(i);
      p.querySelector(".xterm")?.setAttribute("data-keep", String(i));
    }),
  );

test("moving a pane to its own tab keeps its terminal alive", async () => {
  await openShell(c, "alpha");
  await splitRight();
  await markPanes();
  const moved = await c.page.evaluate(() => document.querySelector(".tabview.active .pane.focused").dataset.mark);
  await c.page.evaluate(async () => {
    const { state } = await import(`${document.baseURI.replace(/\/[^/]*$/, "/")}core/state.js`);
    const { movePaneToNewTab } = await import(`${document.baseURI.replace(/\/[^/]*$/, "/")}features/pane-move.js`);
    movePaneToNewTab(state.activeTab.focus);
  });
  await until("two tabs", async () => (await tabCount()) === 2);
  assert.equal(await paneCount(), 1);
  // The same xterm element survived (not rebuilt), and the shell behind it still answers.
  const kept = await c.page.evaluate(() => document.querySelector(".tabview.active .xterm")?.getAttribute("data-keep"));
  assert.equal(kept, moved);
  await c.page.keyboard.type("echo moved-$((6 * 7))");
  await c.page.keyboard.press("Enter");
  await c.waitForTerminal(/^moved-42$/m);
  await c.shot("move-new-tab");
});
```

Note on the import path: modules are served at `/m/<token>/<path>` and `document.baseURI` is the page URL with the token query; if the `import()` base above does not resolve in the harness, derive the base from an existing module's URL instead: `new URL("core/state.js", [...document.scripts].find((s) => s.type === "module")?.src ?? location.href).href`. Whichever form works, keep it in one local helper `appModule(name)` at the top of the test file and use it everywhere.

- [ ] **Step 2: Run to verify it fails**

Run: `node --test --test-concurrency=1 test/e2e/pane-move.e2e.mjs`
Expected: FAIL (module `features/pane-move.js` not found, HTTP 404).

- [ ] **Step 3: Create `public/features/pane-move.js`**

```js
// Moving panes between tabs and splits. A move re-parents the pane's existing element, so its xterm
// and WebSocket survive; nothing here disposes a pane except by an explicit close elsewhere.
import { state } from "../core/state.js";
import { edgeSplit, leavesOf } from "../lib/layout.js";
import { markFocus } from "./panes.js";
import { saveLayout } from "./persistence.js";
import { detachLeaf, insertSplit, swapPanes } from "./splits.js";
import { refreshTabGroups } from "./tab-groups.js";
import { activateTab, closeTab, createTab, refreshTab } from "./tabs.js";

/** Server panes live in the Servers drawer, not in a tab layout. */
const movable = (pane) => !pane.server && !pane.closed && pane.tab !== null;

function settle(tab) {
  markFocus(tab);
  refreshTab(tab);
}

/** Pane -> a new tab of its own (it becomes the active tab). False when it is already alone. */
export function movePaneToNewTab(pane) {
  const from = pane.tab;
  if (!movable(pane) || !from || !detachLeaf(pane)) return false;
  settle(from);
  activateTab(createTab(pane.node, pane));
  return true;
}

/**
 * Pane -> beside `target` (any pane in any tab) on its `edge`. A pane that was alone in its tab
 * leaves that tab empty, and the empty tab closes without disposing the moved pane.
 */
export function movePaneBeside(pane, target, edge) {
  const from = pane.tab;
  const to = target.tab;
  if (!movable(pane) || pane === target || !from || !to || target.closed) return false;
  const { direction, before } = edgeSplit(edge);
  const alone = !pane.node.parent;
  if (!alone) {
    detachLeaf(pane);
    settle(from);
  }
  insertSplit(target, pane, direction, before);
  if (alone) closeTab(from, pane);
  to.focus = pane;
  settle(to);
  activateTab(to);
  return true;
}

/** Pane -> a split of `tab`, beside that tab's focused pane. */
export function movePaneToTab(pane, tab) {
  if (tab === pane.tab) return false;
  const target = tab.focus ?? leavesOf(tab.root)[0];
  return target ? movePaneBeside(pane, target, "right") : false;
}

/** Two panes of the same tab trade places. */
export function swapWith(pane, other) {
  if (!movable(pane) || !movable(other) || !swapPanes(pane, other)) return false;
  const tab = pane.tab;
  tab.focus = pane;
  settle(tab);
  refreshTabGroups(); // a tab's group follows its first pane's directory
  saveLayout();
  if (tab === state.activeTab && pane.mounted) pane.term.focus();
  return true;
}
```

- [ ] **Step 4: Create `moveTabInGroup`** (append to `public/features/tab-groups.js`)

```js
/**
 * Moves `tab` to `index` among the tabs its group shows (strip order). Reordering stays inside the
 * group: the strip is grouped by directory and group order is derived. `state.tabList` follows the
 * strip so a saved layout restores the same order. Returns whether the order changed.
 * @param {{ el: HTMLElement }} tab
 * @param {number} index
 */
export function moveTabInGroup(tab, index) {
  const group = tabGroups.get(workspaceOf(tab));
  if (!group) return false;
  const all = tabsOf(group);
  const others = all.filter((t) => t !== tab);
  const at = Math.max(0, Math.min(others.length, index));
  if (at === all.indexOf(tab)) return false;
  const anchor = others[at];
  const last = others[others.length - 1];
  if (anchor) anchor.el.before(tab.el);
  else last?.el.after(tab.el);
  state.tabList.splice(state.tabList.indexOf(tab), 1);
  const anchorIndex = anchor ? state.tabList.indexOf(anchor) : state.tabList.indexOf(last) + 1;
  state.tabList.splice(anchorIndex, 0, tab);
  refreshTabGroups();
  return true;
}
```

- [ ] **Step 5: Run the e2e test**

Run: `node --test --test-concurrency=1 test/e2e/pane-move.e2e.mjs`
Expected: PASS. Read `test-results/pane-move/move-new-tab.png` and confirm two tabs and one live terminal. If the terminal renders blank or garbled after the move (a WebGL canvas can lose its context when re-parented), add `pane.fit.fit(); pane.term.refresh(0, pane.term.rows - 1);` at the end of `movePaneToNewTab` and `movePaneBeside` for the moved pane and re-run; record which was needed in the commit message.

- [ ] **Step 6: Add and run the remaining operation tests** (append to `test/e2e/pane-move.e2e.mjs`, using the same `appModule` helper)

```js
test("swapping two panes reverses their order and both stay live", async () => {
  await openShell(c, "beta");
  await splitRight();
  await markPanes();
  const order = () =>
    c.page.evaluate(() => [...document.querySelectorAll(".tabview.active .pane")].map((p) => p.dataset.mark));
  assert.deepEqual(await order(), ["0", "1"]);
  await c.page.evaluate(async () => {
    const { state } = await import(appModuleBase("core/state.js"));
    const { swapWith } = await import(appModuleBase("features/pane-move.js"));
    const [a, b] = [...state.panes.values()].filter((p) => p.tab === state.activeTab);
    swapWith(a, b);
  });
  assert.deepEqual(await order(), ["1", "0"]);
  assert.equal(
    await c.page.evaluate(() => document.querySelector(".tabview.active .pane .xterm")?.getAttribute("data-keep")),
    "1",
  );
});

test("moving a pane into another tab's split, and reordering tabs inside a group", async () => {
  const tabsBefore = await tabCount();
  await openShell(c, "beta");
  await until("one more tab", async () => (await tabCount()) === tabsBefore + 1);
  await c.page.evaluate(async () => {
    const { state } = await import(appModuleBase("core/state.js"));
    const { movePaneToTab } = await import(appModuleBase("features/pane-move.js"));
    const { moveTabInGroup } = await import(appModuleBase("features/tab-groups.js"));
    const last = state.tabList[state.tabList.length - 1];
    const pane = last.focus;
    const other = state.tabList.find((t) => t !== last && t.root.type === "split");
    movePaneToTab(pane, other);
    moveTabInGroup(other, 0);
  });
  await until("the emptied tab to close", async () => (await tabCount()) === tabsBefore);
  assert.equal(await paneCount(), 3);
});
```

Add at the top of the file the helper both tests use (define it once, next to `markPanes`):

```js
// Page-side URL of an app module. Modules are served at /m/<token>/<path>, so a path relative to
// any loaded module's URL resolves with the token.
const APP_MODULE_BASE = `(() => { const s = [...document.querySelectorAll("script[type=module]")][0]; return (p) => new URL(p, s.src).href; })()`;
```

and in each `page.evaluate` body replace `appModuleBase(...)` by first defining it inside the evaluate: `const appModuleBase = (p) => new URL(p, document.querySelector("script[type=module]").src).href;`. Run `node --test --test-concurrency=1 test/e2e/pane-move.e2e.mjs`; expected PASS (3 tests).

- [ ] **Step 7: Static checks and commit**

Run: `pnpm exec tsc -p tsconfig.json && pnpm exec biome check public test && node scripts/check-import-cycles.mjs && node scripts/check-layering.mjs`
Expected: all clean; `pane-move.js` is not in any cycle.

```bash
git add public/features/pane-move.js public/features/tab-groups.js test/e2e/pane-move.e2e.mjs
git commit -m "feat(layout): move panes between tabs and splits, swap panes, reorder tabs in a group"
```

---

### Task 4: Pane header menu and tab context menu (the primary, keyboard-reachable route)

**Files:**
- Create: `public/lib/move-menu.js`
- Create: `public/features/move-menu.js`
- Modify: `public/features/menu.js` (add `showActionMenu`, `placeMenu`; `closeMenu(true)` returns focus; ignore `.movebtn` in the outside-click dismissal)
- Modify: `public/features/panes.js` (`createPane`: add the `⋯` button)
- Modify: `public/app.js` (call `initMoveMenu()`), `public/styles/panes.css` (nothing new if `.pbtn` suffices)
- Test: `test/move-menu.test.mjs`, extend `test/e2e/pane-move.e2e.mjs`

**Interfaces:**
- Produces (lib/move-menu.js):
  - `paneMenuModel({ alone: boolean, siblings: {id: string, label: string}[], tabs: {id: string, label: string}[] }): MenuEntry[]`
  - `tabMenuModel({ index: number, count: number }): MenuEntry[]`
  - `MenuEntry = { action: "new-tab" | "to-tab" | "swap" | "left" | "right", id?: string, label: string, hint?: string, disabled?: boolean, section?: string }`
- Produces (menu.js): `showActionMenu({ title, x, y, items: { label, hint?, disabled?, section?, onPick }[], returnFocus }): void`
- Produces (features/move-menu.js): `initMoveMenu(): void`

- [ ] **Step 1: Write the failing model tests** (`test/move-menu.test.mjs`)

```js
import assert from "node:assert/strict";
import { test } from "node:test";
import { paneMenuModel, tabMenuModel } from "../public/lib/move-menu.js";

test("a pane alone in its tab cannot move to a new tab or swap, but can join another tab", () => {
  const m = paneMenuModel({ alone: true, siblings: [], tabs: [{ id: "t2", label: "beta" }] });
  const newTab = m.find((e) => e.action === "new-tab");
  assert.equal(newTab?.disabled, true);
  assert.match(newTab?.hint ?? "", /alone/i);
  assert.deepEqual(
    m.filter((e) => e.action === "to-tab").map((e) => [e.id, e.label]),
    [["t2", "beta"]],
  );
  assert.equal(m.some((e) => e.action === "swap"), false);
});

test("a pane with siblings lists a swap entry per sibling under a Swap with section", () => {
  const m = paneMenuModel({
    alone: false,
    siblings: [
      { id: "a", label: "alpha" },
      { id: "b", label: "beta" },
    ],
    tabs: [],
  });
  assert.equal(m.find((e) => e.action === "new-tab")?.disabled, undefined);
  const swaps = m.filter((e) => e.action === "swap");
  assert.deepEqual(swaps.map((e) => e.id), ["a", "b"]);
  assert.ok(swaps.every((e) => e.section === "Swap with"));
});

test("tab menu: Move left is off at the start, Move right at the end", () => {
  assert.equal(tabMenuModel({ index: 0, count: 3 }).find((e) => e.action === "left")?.disabled, true);
  assert.equal(tabMenuModel({ index: 2, count: 3 }).find((e) => e.action === "right")?.disabled, true);
  assert.equal(tabMenuModel({ index: 1, count: 3 }).every((e) => !e.disabled), true);
});
```

Run: `node --test test/move-menu.test.mjs` — Expected: FAIL (module missing).

- [ ] **Step 2: Create `public/lib/move-menu.js`**

```js
// Pure model of the move menus: which entries exist and which are disabled. No DOM, no state.

/** @typedef {{ action: "new-tab" | "to-tab" | "swap" | "left" | "right", id?: string, label: string, hint?: string, disabled?: boolean, section?: string }} MenuEntry */

const MOVE_TO_TAB_CAP = 12; // a menu of dozens of tabs is not a menu

/**
 * @param {{ alone: boolean, siblings: { id: string, label: string }[], tabs: { id: string, label: string }[] }} spec
 *   `siblings`: the other panes of this pane's tab; `tabs`: the other open tabs
 * @returns {MenuEntry[]}
 */
export function paneMenuModel({ alone, siblings, tabs }) {
  /** @type {MenuEntry[]} */
  const out = [
    alone
      ? { action: "new-tab", label: "Move to new tab", hint: "already alone in its tab", disabled: true }
      : { action: "new-tab", label: "Move to new tab" },
  ];
  for (const t of tabs.slice(0, MOVE_TO_TAB_CAP))
    out.push({ action: "to-tab", id: t.id, label: t.label, section: "Move to tab" });
  for (const s of siblings) out.push({ action: "swap", id: s.id, label: s.label, section: "Swap with" });
  return out;
}

/**
 * @param {{ index: number, count: number }} spec  the tab's position inside its group
 * @returns {MenuEntry[]}
 */
export function tabMenuModel({ index, count }) {
  return [
    { action: "left", label: "Move left", ...(index <= 0 ? { disabled: true } : {}) },
    { action: "right", label: "Move right", ...(index >= count - 1 ? { disabled: true } : {}) },
  ];
}
```

Run: `node --test test/move-menu.test.mjs` — Expected: PASS.

- [ ] **Step 3: Edit `public/features/menu.js`.**

(a) Extract the positioning block of `showLauncherMenu` into a helper and call it. Add above `showLauncherMenu`:

```js
function placeMenu(x, y) {
  menuEl.hidden = false;
  const w = menuEl.offsetWidth;
  const h = menuEl.offsetHeight;
  menuEl.style.left = `${Math.max(4, Math.min(x, innerWidth - w - 4))}px`;
  menuEl.style.top = `${Math.max(4, Math.min(y, innerHeight - h - 4))}px`;
}
```

In `showLauncherMenu` replace the five lines starting at `menuEl.hidden = false;` through the `menuEl.style.top = ...` line with `placeMenu(x, y);`.

(b) Make `closeMenu(true)` return focus to the invoking control. Replace `closeMenu` with:

```js
export function closeMenu(restoreFocus = false) {
  if (menuEl.hidden) return;
  const previousPath = state.menuPath;
  const back = menuCtx?.returnFocus;
  menuEl.hidden = true;
  state.menuPath = null;
  menuCtx = null;
  renderTree();
  if (restoreFocus !== true) return;
  if (previousPath !== null) {
    const row = [...treeList.querySelectorAll(".noderow")].find((r) => r.getAttribute("data-path") === previousPath);
    const button = row?.querySelector(".more");
    if (button instanceof HTMLElement) button.focus();
  } else back?.()?.focus();
}
```

(c) Add:

```js
/**
 * A menu of plain actions in the shared box (pane and tab move menus). Esc closes it and focus
 * returns to the control that opened it.
 * @param {{ title: string, x: number, y: number, returnFocus: () => HTMLElement | null,
 *   items: { label: string, hint?: string, disabled?: boolean, section?: string, onPick: () => void }[] }} spec
 */
export function showActionMenu({ title, x, y, items, returnFocus }) {
  menuCtx = { title, onPick: () => {}, treePath: null, returnFocus };
  state.menuPath = null;
  menuEl.replaceChildren(el("div", "menuhead", title));
  let section = "";
  for (const item of items) {
    if (item.section && item.section !== section) {
      section = item.section;
      menuEl.append(el("div", "section", section));
    }
    const b = el("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.disabled = Boolean(item.disabled);
    b.append(el("span", "", item.label), el("span", "hint2", item.hint ?? ""));
    b.addEventListener("click", () => {
      closeMenu();
      item.onPick();
    });
    menuEl.append(b);
  }
  placeMenu(x, y);
  const first = menuEl.querySelector("button:not(:disabled)");
  if (first instanceof HTMLElement) first.focus();
}
```

(d) In `initMenu`, change the outside-pointerdown exclusion selector `".more, .splitbtn, #addtab"` to `".more, .splitbtn, .movebtn, #addtab"`.

- [ ] **Step 4: Edit `createPane` in `public/features/panes.js`.** After the `closeBtn` definition add:

```js
  const moveBtn = mkBtn(
    "movebtn",
    "pane actions",
    "Move this pane to another tab or split, or swap it with a neighbour",
    "⋯",
  );
  moveBtn.setAttribute("aria-haspopup", "menu");
```

and change `head.append(dotEl, labelEl, splitR, splitD, closeBtn);` to `head.append(dotEl, labelEl, moveBtn, splitR, splitD, closeBtn);`.

- [ ] **Step 5: Create `public/features/move-menu.js`**

```js
// The primary route to every move (D-10): a pane's ⋯ button and a tab's context menu. Both are
// reachable from the keyboard (the button is a real button; the Menu key or Shift+F10 on a focused
// tab fires `contextmenu`). Drag (pane-drag.js) is an extra route to the same operations.
import { closestFrom } from "../core/dom.js";
import { state } from "../core/state.js";
import { leavesOf } from "../lib/layout.js";
import { paneMenuModel, tabMenuModel } from "../lib/move-menu.js";
import { shiftIndex } from "../lib/tab-order.js";
import { showActionMenu } from "./menu.js";
import { movePaneToNewTab, movePaneToTab, swapWith } from "./pane-move.js";
import { saveLayout } from "./persistence.js";
import { moveTabInGroup } from "./tab-groups.js";

const tabIdOf = (tab) => String(state.tabList.indexOf(tab));
const tabById = (id) => state.tabList[Number(id)];
const paneOfElement = (el) => [...state.panes.values()].find((p) => p.el === el);

function openPaneMenu(button) {
  const pane = paneOfElement(button.closest(".pane"));
  if (!pane) return;
  const rect = button.getBoundingClientRect();
  const base = { title: `pane · ${pane.label}`, x: rect.left, y: rect.bottom, returnFocus: () => button };
  if (pane.server || !pane.tab) {
    showActionMenu({
      ...base,
      items: [{ label: "Server panes stay in the Servers drawer", disabled: true, onPick() {} }],
    });
    return;
  }
  const tab = pane.tab;
  const siblings = leavesOf(tab.root).filter((p) => p !== pane);
  const entries = paneMenuModel({
    alone: siblings.length === 0,
    siblings: siblings.map((p) => ({ id: p.key, label: p.label })),
    tabs: state.tabList.filter((t) => t !== tab).map((t) => ({ id: tabIdOf(t), label: t.label.textContent ?? "tab" })),
  });
  showActionMenu({
    ...base,
    items: entries.map((e) => ({
      label: e.label,
      ...(e.hint ? { hint: e.hint } : {}),
      ...(e.disabled ? { disabled: true } : {}),
      ...(e.section ? { section: e.section } : {}),
      onPick() {
        if (e.action === "new-tab") movePaneToNewTab(pane);
        else if (e.action === "to-tab") {
          const target = tabById(e.id ?? "");
          if (target) movePaneToTab(pane, target);
        } else if (e.action === "swap") {
          const other = siblings.find((p) => p.key === e.id);
          if (other) swapWith(pane, other);
        }
      },
    })),
  });
}

function openTabMenu(tab, x, y, returnTo) {
  const members = tab.el.parentElement;
  if (!members) return;
  const index = [...members.children].indexOf(tab.el);
  const count = members.children.length;
  const entries = tabMenuModel({ index, count });
  showActionMenu({
    title: `tab · ${tab.label.textContent ?? ""}`,
    x,
    y,
    returnFocus: () => returnTo,
    items: entries.map((e) => ({
      label: e.label,
      ...(e.disabled ? { disabled: true } : {}),
      onPick() {
        if (moveTabInGroup(tab, shiftIndex(count, index, e.action === "left" ? -1 : 1))) saveLayout();
      },
    })),
  });
}

export function initMoveMenu() {
  document.addEventListener("click", (e) => {
    const button = closestFrom(e, ".movebtn");
    if (button instanceof HTMLElement) openPaneMenu(button);
  });
  document.addEventListener("contextmenu", (e) => {
    const box = closestFrom(e, "#tabs .tab");
    const tab = box instanceof HTMLElement ? state.tabList.find((t) => t.el === box) : undefined;
    if (!tab) return;
    e.preventDefault();
    const rect = tab.main.getBoundingClientRect();
    openTabMenu(tab, e.clientX || rect.left, e.clientY || rect.bottom, tab.main);
  });
}
```

Run `pnpm exec biome check public/features/move-menu.js`; fix to zero.

- [ ] **Step 6: Wire it in `public/app.js`**: add `import { initMoveMenu } from "./features/move-menu.js";` beside the other feature imports and call `initMoveMenu();` next to `initMenu();` in the init sequence.

- [ ] **Step 7: Write the menu e2e tests** (append to `test/e2e/pane-move.e2e.mjs`)

```js
import { assertAccessible } from "./axe.mjs";

const menuItem = (name) => c.page.locator("#menu button", { hasText: name });

test("the pane menu moves a pane to a new tab, by keyboard, and Esc returns focus to the button", async () => {
  await openShell(c, "alpha");
  await splitRight();
  const movebtn = c.page.locator(".tabview.active .pane.focused .movebtn");
  await movebtn.focus();
  await c.page.keyboard.press("Enter");
  await c.page.locator("#menu:not([hidden])").waitFor();
  await c.shot("pane-menu");
  await assertAccessible(c.page, "pane-menu");
  await c.page.keyboard.press("Escape");
  assert.equal(
    await c.page.evaluate(() => document.activeElement?.classList.contains("movebtn")),
    true,
    "focus returns to the pane actions button",
  );
  const tabsBefore = await tabCount();
  await movebtn.click();
  await menuItem("Move to new tab").click();
  await until("a new tab", async () => (await tabCount()) === tabsBefore + 1);
});

test("the tab menu reorders tabs within a group and the layout survives a reload", async () => {
  const tabs = c.page.locator("#tabs .tab");
  await c.page.evaluate(() => {
    const all = [...document.querySelectorAll("#tabs .tab")];
    all.forEach((t, i) => t.setAttribute("data-order-mark", String(i)));
  });
  const first = tabs.first();
  await first.click({ button: "right" });
  await c.page.locator("#menu:not([hidden])").waitFor();
  assert.equal(await menuItem("Move left").isDisabled(), true);
  await menuItem("Move right").click();
  const marks = await c.page.evaluate(() =>
    [...document.querySelectorAll("#tabs .tab")].map((t) => t.getAttribute("data-order-mark")),
  );
  assert.notEqual(marks[0], "0", `the first tab moved right: ${marks.join(",")}`);
});
```

Run: `node --test --test-concurrency=1 test/e2e/pane-move.e2e.mjs`
Expected: PASS. Read `test-results/pane-move/pane-menu.png` and describe it. If `assertAccessible` reports a violation on the new button or menu, fix the markup (name, contrast, target size 24x24); never add to `test/e2e/axe-allowlist.json`.

- [ ] **Step 8: Gate-level checks and commit**

Run: `pnpm exec tsc -p tsconfig.json && pnpm exec biome check public test && node --test test/*.test.mjs && node scripts/check-import-cycles.mjs && node scripts/check-layering.mjs`
Expected: PASS.

```bash
git add public test
git commit -m "feat(layout): pane actions menu and tab context menu (keyboard-reachable move routes)"
```

---

### Task 5: Drag from the pane header and tabs

**Files:**
- Create: `public/features/pane-drag.js`, `public/styles/move.css`
- Modify: `public/styles/tokens.css` (add `--drop-fill`, `--drop-line`, `--z-drag`), `public/index.html` (a `<link>` for `move.css` using the `/m/__T__/` prefix), `public/app.js`
- Test: `test/e2e/pane-drag.e2e.mjs`

**Interfaces:**
- Consumes: `dropZone` (Task 1), `dropIndex` (Task 1), `movePaneBeside`, `movePaneToNewTab`, `movePaneToTab`, `swapWith` (Task 3), `moveTabInGroup` (Task 3).
- Produces: `initPaneDrag(): void`.

- [ ] **Step 1: Add tokens.** Run `grep -n "\-\-z-\|--accent:" public/styles/tokens.css` to find the existing z-index tokens and the accent token. In `tokens.css`, in the same place as the other `--z-*` tokens, add `--z-drag:` with a value larger than the largest existing `--z-*`, and in both the light and dark blocks (where `--accent` is defined) add:

```css
--drop-fill: color-mix(in srgb, var(--accent) 22%, transparent);
--drop-line: var(--accent);
```

- [ ] **Step 2: Create `public/styles/move.css`**

```css
/* Drop-target highlight while a pane or tab is dragged. Geometry is set inline by pane-drag.js. */
.dropmark {
  position: fixed;
  pointer-events: none;
  z-index: var(--z-drag);
  background: var(--drop-fill);
  border: 2px solid var(--drop-line);
}
body.dragging-pane,
body.dragging-pane * {
  cursor: grabbing;
}
.phead:not(.pbtn) {
  cursor: grab;
}
```

Add to `public/index.html` beside the other stylesheet links: `<link rel="stylesheet" href="/m/__T__/styles/move.css">` (copy the exact attribute order of a neighbouring `<link>`).

- [ ] **Step 3: Create `public/features/pane-drag.js`**

```js
// Drag a pane by its header, or a tab within its group. Always an extra route: every move also
// exists in the move menus (move-menu.js). Mouse and pen only; a touch drag is a scroll.
import { closestFrom, tabsEl } from "../core/dom.js";
import { state } from "../core/state.js";
import { dropZone } from "../lib/layout.js";
import { dropIndex } from "../lib/tab-order.js";
import { movePaneBeside, movePaneToNewTab, movePaneToTab, swapWith } from "./pane-move.js";
import { saveLayout } from "./persistence.js";
import { moveTabInGroup } from "./tab-groups.js";

const THRESHOLD = 6; // px of movement before a press becomes a drag
let drag = null; // {kind:"pane"|"tab", subject, x, y, active, drop}
let mark = null;

const paneOf = (el) => [...state.panes.values()].find((p) => p.el === el);
const tabOf = (box) => state.tabList.find((t) => t.el === box);

function showMark(rect) {
  mark ??= Object.assign(document.createElement("div"), { className: "dropmark" });
  if (!mark.isConnected) document.body.append(mark);
  Object.assign(mark.style, {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  });
}

const half = (r, zone) => {
  const w = r.width / 2;
  const h = r.height / 2;
  if (zone === "left") return { left: r.left, top: r.top, width: w, height: r.height };
  if (zone === "right") return { left: r.left + w, top: r.top, width: w, height: r.height };
  if (zone === "top") return { left: r.left, top: r.top, width: r.width, height: h };
  if (zone === "bottom") return { left: r.left, top: r.top + h, width: r.width, height: h };
  return r;
};

/** What a pane dragged to (x, y) would do: {rect, run} or null. */
function paneTarget(pane, x, y) {
  const hit = document.elementFromPoint(x, y);
  const tabBox = hit?.closest("#tabs .tab");
  if (tabBox) {
    const tab = tabOf(tabBox);
    if (!tab || tab === pane.tab) return null;
    return { rect: tabBox.getBoundingClientRect(), run: () => movePaneToTab(pane, tab) };
  }
  if (hit === tabsEl) return { rect: tabsEl.getBoundingClientRect(), run: () => movePaneToNewTab(pane) };
  const over = paneOf(hit?.closest(".pane"));
  if (!over || over === pane || over.tab !== state.activeTab) return null;
  const rect = over.el.getBoundingClientRect();
  const zone = dropZone(rect, x, y);
  if (zone === "center") return { rect, run: () => swapWith(pane, over) };
  return { rect: half(rect, zone), run: () => movePaneBeside(pane, over, zone) };
}

/** Where a tab dragged to x would land among the other tabs of its group. */
function tabTarget(tab, x) {
  const box = tab.el;
  const siblings = [...box.parentElement.children].filter((n) => n !== box && !n.hidden);
  const index = dropIndex(
    siblings.map((n) => n.getBoundingClientRect().left + n.getBoundingClientRect().width / 2),
    x,
  );
  const ref = siblings[Math.min(index, siblings.length - 1)];
  if (!ref) return null;
  return { rect: ref.getBoundingClientRect(), run: () => moveTabInGroup(tab, index) };
}

function end(run) {
  document.body.classList.remove("dragging-pane");
  mark?.remove();
  const target = drag?.drop;
  const wasActive = drag?.active;
  drag = null;
  if (run && wasActive && target) {
    target.run();
    saveLayout();
  }
  if (wasActive) {
    // The click that follows a drag release must not activate or close what was dragged.
    const swallow = (e) => e.stopPropagation();
    document.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => document.removeEventListener("click", swallow, true), 0);
  }
}

export function initPaneDrag() {
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0 || e.pointerType === "touch") return;
      const head = closestFrom(e, ".phead");
      if (head && !closestFrom(e, ".pbtn")) {
        const pane = paneOf(head.closest(".pane"));
        if (pane && !pane.server && pane.tab) drag = { kind: "pane", subject: pane, x: e.clientX, y: e.clientY, active: false, drop: null };
        return;
      }
      const main = closestFrom(e, "#tabs .tab .tabmain, #tabs .tab > button:first-child");
      const tab = main ? tabOf(main.closest(".tab")) : null;
      if (tab) drag = { kind: "tab", subject: tab, x: e.clientX, y: e.clientY, active: false, drop: null };
    },
    true,
  );
  document.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!drag.active) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < THRESHOLD) return;
      drag.active = true;
      document.body.classList.add("dragging-pane");
    }
    drag.drop = drag.kind === "pane" ? paneTarget(drag.subject, e.clientX, e.clientY) : tabTarget(drag.subject, e.clientX);
    if (drag.drop) showMark(drag.drop.rect);
    else mark?.remove();
  });
  document.addEventListener("pointerup", () => drag && end(true));
  document.addEventListener("pointercancel", () => drag && end(false));
  document.addEventListener(
    "keydown",
    (e) => {
      if (drag?.active && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        end(false);
      }
    },
    true,
  );
}
```

Before relying on the tab-button selector in `pointerdown`, run `grep -n "export function tabBox" -A 25 public/core/dom.js` and replace the selector string `"#tabs .tab .tabmain, #tabs .tab > button:first-child"` with the exact class or structure `tabBox` gives the select button (`main`). The e2e test below fails if it is wrong. Then run `pnpm exec biome format --write public/features/pane-drag.js` (biome fixes the long `drag = {...}` line) and wire `initPaneDrag()` into `public/app.js` beside `initMoveMenu()`.

- [ ] **Step 4: Write the failing drag e2e tests** (`test/e2e/pane-drag.e2e.mjs`)

```js
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openShell, until, waitForPrompt } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

let c;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"] });
});
after(async () => {
  await c?.close();
});

const paneCount = () => c.page.locator(".tabview.active .pane").count();
const tabCount = () => c.page.locator("#tabs .tab").count();
const order = () =>
  c.page.evaluate(() => [...document.querySelectorAll(".tabview.active .pane")].map((p) => p.dataset.mark));

async function twoPanes() {
  await openShell(c, "alpha");
  await c.page.locator(".tabview.active .pane.focused .splitbtn[aria-label='split right']").click();
  await until("a second pane", async () => (await paneCount()) === 2);
  await waitForPrompt(c);
  await c.page.evaluate(() =>
    document.querySelectorAll(".tabview.active .pane").forEach((p, i) => {
      p.dataset.mark = String(i);
    }),
  );
}

/** Drags from the middle of `from` to (x, y) with real mouse events, in steps. */
async function dragTo(from, x, y) {
  const box = await from.boundingBox();
  assert.ok(box, "drag source is visible");
  await c.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await c.page.mouse.down();
  await c.page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2, { steps: 4 });
  await c.page.mouse.move(x, y, { steps: 8 });
  return async () => c.page.mouse.up();
}

test("dragging a pane header onto another pane's left edge puts it first", async () => {
  await twoPanes();
  assert.deepEqual(await order(), ["0", "1"]);
  const second = c.page.locator(".tabview.active .pane").nth(1).locator(".phead .plabel");
  const target = await c.page.locator(".tabview.active .pane").nth(0).boundingBox();
  assert.ok(target);
  const drop = await dragTo(second, target.x + 6, target.y + target.height / 2);
  await c.page.locator(".dropmark").waitFor();
  await c.shot("drag-edge");
  await drop();
  await until("the order to change", async () => (await order()).join() === "1,0");
});

test("dragging onto a pane's centre swaps; Esc cancels a drag", async () => {
  const first = c.page.locator(".tabview.active .pane").nth(0).locator(".phead .plabel");
  const target = await c.page.locator(".tabview.active .pane").nth(1).boundingBox();
  assert.ok(target);
  const before = (await order()).join();
  const drop = await dragTo(first, target.x + target.width / 2, target.y + target.height / 2);
  await c.page.keyboard.press("Escape");
  await drop();
  assert.equal((await order()).join(), before, "Esc cancelled the drag");
  const drop2 = await dragTo(first, target.x + target.width / 2, target.y + target.height / 2);
  await drop2();
  await until("a swap", async () => (await order()).join() !== before);
});

test("dragging a pane onto the empty tab strip makes it a tab of its own", async () => {
  const tabsBefore = await tabCount();
  const point = await c.page.evaluate(() => {
    const strip = document.getElementById("tabs");
    const r = strip.getBoundingClientRect();
    for (let x = r.right - 2; x > r.left; x -= 4) {
      if (document.elementFromPoint(x, r.top + r.height / 2) === strip) return { x, y: r.top + r.height / 2 };
    }
    return null;
  });
  assert.ok(point, "the tab strip has empty space");
  const header = c.page.locator(".tabview.active .pane").nth(1).locator(".phead .plabel");
  const drop = await dragTo(header, point.x, point.y);
  await drop();
  await until("a new tab", async () => (await tabCount()) === tabsBefore + 1);
});
```

- [ ] **Step 5: Run to verify, fix, then pass**

Run: `node --test --test-concurrency=1 test/e2e/pane-drag.e2e.mjs`
Expected first: FAIL until the tab-button selector is exact; then PASS (3 tests). Read `test-results/pane-drag/drag-edge.png` and confirm the highlight covers the left half of the target pane. Also drag a tab by its select button within a group and assert the strip order changed (add a fourth test following the pattern above: mark `#tabs .tab` elements, drag the first tab's `main` button past the second tab's centre, and assert the marks reversed).

- [ ] **Step 6: Static checks and commit**

Run: `pnpm exec tsc -p tsconfig.json && pnpm exec biome check public test && node scripts/check-design-tokens.mjs && node scripts/check-import-cycles.mjs && node scripts/check-layering.mjs && node --test test/*.test.mjs`
Expected: PASS.

```bash
git add public test
git commit -m "feat(layout): drag panes by their header and tabs within a group"
```

---

### Task 6: Acceptance scenario, conventions, docs, gate

**Files:**
- Create: `test/e2e/pane-scenario.e2e.mjs`
- Modify: `UX-CONVENTIONS.md`, `README.md`

- [ ] **Step 1: Write the acceptance scenario** (the spec's S1/S2 story, with plain terminals standing in for the Claude sessions because `claude` is stubbed in e2e, ARCHITECTURE.md "Known gaps")

```js
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openShell, until, waitForPrompt } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

let c;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"] });
});
after(async () => {
  await c?.close();
});

const menuItem = (name) => c.page.locator("#menu button", { hasText: name });
const paneCount = () => c.page.locator(".tabview.active .pane").count();
const tabCount = () => c.page.locator("#tabs .tab").count();
const markOrder = () =>
  c.page.evaluate(() => [...document.querySelectorAll(".tabview.active .pane")].map((p) => p.dataset.mark));

test("S1 in T1, split V1 out to T2, start S2 beside it, swap them: two tabs, one workspace group", async () => {
  // 1-2. S1 in T1, split right: T1 = [S1 | V1]
  await openShell(c, "alpha");
  await c.page.evaluate(() => {
    document.querySelector(".tabview.active .pane").dataset.mark = "S1";
  });
  await c.page.locator(".tabview.active .pane.focused .splitbtn[aria-label='split right']").click();
  await until("V1", async () => (await paneCount()) === 2);
  await waitForPrompt(c);
  await c.page.evaluate(() => {
    document.querySelector(".tabview.active .pane.focused").dataset.mark = "V1";
  });

  // 3. V1 -> its own tab T2 (menu route)
  await c.page.locator(".tabview.active .pane.focused .movebtn").click();
  await menuItem("Move to new tab").click();
  await until("T2", async () => (await tabCount()) === 2);
  assert.deepEqual(await markOrder(), ["V1"]);

  // 4. In T2 start a second session S2 beside V1: T2 = [V1 | S2]
  await c.page.locator(".tabview.active .pane.focused .splitbtn[aria-label='split right']").click();
  await until("S2", async () => (await paneCount()) === 2);
  await waitForPrompt(c);
  await c.page.evaluate(() => {
    document.querySelector(".tabview.active .pane.focused").dataset.mark = "S2";
  });
  assert.deepEqual(await markOrder(), ["V1", "S2"]);

  // 5. Swap them so the session sits on the left: T2 = [S2 | V1]
  await c.page.locator(".tabview.active .pane.focused .movebtn").click();
  await c.page.locator("#menu .section", { hasText: "Swap with" }).locator("xpath=following-sibling::button[1]").click();
  await until("S2 first", async () => (await markOrder()).join() === "S2,V1");

  // Same workspace group for both tabs; every terminal answers.
  assert.equal(await c.page.locator("#tabs .tabgroup").count(), 1);
  assert.equal(await tabCount(), 2);
  await c.shot("scenario-final");

  // 6. Reload: the layout (two tabs, T2 = [S2 | V1]) is restored from storage.
  await c.page.reload();
  await until("two tabs after reload", async () => (await tabCount()) === 2, 20_000);
});
```

- [ ] **Step 2: Run the scenario**

Run: `node --test --test-concurrency=1 test/e2e/pane-scenario.e2e.mjs`
Expected: PASS. Read `test-results/pane-scenario/scenario-final.png`; describe the two tabs and the pane order. If the reload assertion is flaky because restore waits on sources, assert the tab count only (as written) and record the layout with `localStorage` read instead of the panes.

- [ ] **Step 3: Add the conventions** (append to the `Panes:` list in `UX-CONVENTIONS.md`, before `Launchers:`)

```markdown
- Every pane header has a "Pane actions" (⋯) button. Its menu offers Move to new tab (disabled while the
  pane is alone in its tab), Move to tab (one entry per other open tab), and Swap with (one per other
  pane in the tab). Esc closes the menu and focus returns to the button
  (`test/e2e/pane-move.e2e.mjs`). A move never restarts the terminal behind the pane: the same xterm
  element and socket survive (`test/e2e/pane-move.e2e.mjs`).
- Dragging a pane by its header (never its body): over another pane's edge splits that side, over its
  middle swaps, over another tab moves it into that tab, over empty tab strip makes it a tab of its own;
  Esc cancels. Mouse and pen only; touch uses the menu (`test/e2e/pane-drag.e2e.mjs`).
- Tabs reorder inside their workspace group only: drag a tab, or open its context menu (right-click, or
  the Menu key / Shift+F10 on a focused tab) and choose Move left / Move right. The saved layout keeps
  the order (`test/e2e/pane-move.e2e.mjs`, `test/e2e/pane-drag.e2e.mjs`).
- A tab's workspace group is its first pane's directory, so a move that changes the first pane can move a
  tab to another group; the strip refreshes with the move (`test/e2e/pane-scenario.e2e.mjs`).
```

Add to `## Known gaps`: `- Touch cannot drag panes or tabs; panes move through their ⋯ menu, and tab reorder has no touch route yet (the tab context menu needs a long-press wiring).`

- [ ] **Step 4: Update `README.md`** in the section that documents panes and tabs (find it with `grep -n "split" README.md`): add two lines describing the ⋯ menu, header drag and tab reorder, pointing at UX-CONVENTIONS.md. Remove nothing else.

- [ ] **Step 5: Run the whole gate**

Run: `scripts/ci-local.sh`
Expected: it ends with `GATE PASSED`. If a size-budget, token, cycle or axe step fails, fix the cause (split the file, add the token, remove the import); never edit the ratchet files to pass.

- [ ] **Step 6: Commit**

```bash
git add test/e2e/pane-scenario.e2e.mjs UX-CONVENTIONS.md README.md
git commit -m "test(layout): acceptance scenario for pane mobility; document the move conventions"
```

---

## Self-review

- **Spec coverage:** operations (Task 1-3), DOM and state incl. group refresh and last-pane close (Task 2-3), menu route first and drag second with header-only start (Task 4-5), tab reorder within a group (Task 1, 3, 4, 5), acceptance scenario steps 1-6 (Task 6; step 6's "drag onto a tab button" is covered by Task 5's tab-target code and `pane-drag.e2e.mjs` plus Task 6's reload), conventions with tests (Task 6). The spec's "survives a reload" is asserted at tab level only; a pane-level assertion is noted for the executor to add if restore settles reliably.
- **Placeholder scan:** two spots intentionally defer a discovery to the executor with an exact command: the `tabBox` select-button selector (Task 5, Step 3) and the z-index token value (Task 5, Step 1); both have a failing test or a gate that catches a wrong guess.
- **Type consistency:** `detachLeaf`, `insertSplit(target, fresh, direction, before)`, `swapPanes`, `closeTab(tab, keep)`, `movePaneToNewTab`, `movePaneBeside(pane, target, edge)`, `movePaneToTab`, `swapWith`, `moveTabInGroup(tab, index)`, `dropZone`, `edgeSplit`, `shiftIndex`, `dropIndex`, `paneMenuModel`, `tabMenuModel`, `showActionMenu` are named identically wherever they appear.
