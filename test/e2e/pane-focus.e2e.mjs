// The focused pane is visibly distinguished from an unfocused one (DESIGN.md: visible focus;
// UX-CONVENTIONS.md "Panes"). chrome.e2e.mjs proves the indicator never paints over the terminal;
// this proves it is there.
//
// Acceptance criteria:
//  - With two panes in a tab, exactly one is focused; its outer border and its header underline are
//    drawn in a different colour from the other pane's, and the border stands out from the
//    terminal background by at least 3:1.
//  - Clicking the other pane moves the indicator with it.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

const UI_CONTRAST_MIN = 3;

/** @type {import("./flows.mjs").Cockpit} */
let c;
before(async () => {
  c = await launchCockpit({
    workspaceDirs: ["alpha"],
    launchers: [{ id: "sh", label: "Shell", command: null }],
  });
});
after(async () => {
  await c?.close();
});

/** The colours that carry the focus indicator, per pane of the active tab, in layout order. */
const paneColours = () =>
  c.page.evaluate(() =>
    [...document.querySelectorAll(".tabview.active .pane")].map((pane) => {
      const head = /** @type {Element} */ (pane.querySelector(".phead"));
      return {
        focused: pane.classList.contains("focused"),
        border: getComputedStyle(pane).borderTopColor,
        underline: getComputedStyle(head).borderBottomColor,
        terminalBg: getComputedStyle(pane).backgroundColor,
      };
    }),
  );

/** WCAG contrast ratio of two computed `rgb(...)` colours. */
function contrast(/** @type {string} */ a, /** @type {string} */ b) {
  const lum = (/** @type {string} */ css) => {
    const [r = 0, g = 0, bl = 0] = (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
      const channel = Number(v) / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi = 0, lo = 0] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** @param {Awaited<ReturnType<typeof paneColours>>} panes */
function assertOnlyFocusedIsMarked(panes) {
  assert.equal(panes.length, 2, "two panes in the tab");
  const focused = panes.filter((p) => p.focused);
  const other = panes.find((p) => !p.focused);
  assert.equal(focused.length, 1, "exactly one pane is focused");
  assert.ok(focused[0] && other);
  assert.notEqual(focused[0].border, other.border, "the outer border differs");
  assert.notEqual(focused[0].underline, other.underline, "the header underline differs");
  const ratio = contrast(focused[0].border, focused[0].terminalBg);
  assert.ok(ratio >= UI_CONTRAST_MIN, `focused border is ${ratio.toFixed(2)}:1 against the terminal, needs 3:1`);
}

test("the focused pane's border and header underline differ from an unfocused pane's", async () => {
  await openShell(c, "alpha");
  await c.page.locator(".tabview.active .pane .splitbtn").first().click(); // "split right"
  await until("the second pane", async () => (await c.page.locator(".tabview.active .pane").count()) === 2);
  await c.page.locator(".tabview.active .pane.focused .xterm").first().waitFor();
  assertOnlyFocusedIsMarked(await paneColours());
  await c.shot("two-panes");
});

test("clicking the other pane moves the indicator", async () => {
  const before = await paneColours();
  const unfocused = before.findIndex((p) => !p.focused);
  await c.page.locator(".tabview.active .pane").nth(unfocused).locator(".xterm").first().click();
  await until("focus to move", async () => (await paneColours())[unfocused]?.focused === true);
  const after = await paneColours();
  assertOnlyFocusedIsMarked(after);
  assert.equal(
    after.findIndex((p) => p.focused),
    unfocused,
  );
  await c.shot("two-panes-moved");
});
