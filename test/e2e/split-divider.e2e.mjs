// Split divider acceptance flow.
// Acceptance: side-by-side and stacked separators expose the first pane share (0–100), keep the
// resize-axis arrow keys and pointer drag within measured 120px pane bounds, retain focus, restore
// saved ratios, and provide a 24px target with visible focus in desktop and narrow layouts.
// Coverage gaps: physical touch hardware, macOS, and screen-reader speech are not available here.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { splitDown, splitRight } from "./pane-kit.mjs";
import { focusTerminal } from "./terminal-keys.mjs";
import { fillTerminal, measureLastRow, settleTerminal } from "./terminal-rows.mjs";

let c;
beforeEach(async () => {
  c = await launchCockpit({
    workspaceDirs: ["alpha"],
    launchers: [{ id: "sh", label: "Shell", command: null }],
  });
  await openShell(c, "alpha");
});
afterEach(async () => c?.close());

for (const orientation of ["row", "col"]) {
  test(`${orientation} divider exposes and updates its percentage`, async () => {
    await c.page.emulateMedia({ colorScheme: "light" });
    await (orientation === "row" ? splitRight(c) : splitDown(c));
    const divider = c.page.getByRole("separator", { name: "resize panes" });
    await assertAccessible(c.page, `split-divider-${orientation}-created`);
    await c.shot(`${orientation}-default-light`);
    assert.equal(await divider.getAttribute("title"), "drag to resize");
    assert.equal(await divider.getAttribute("aria-orientation"), orientation === "row" ? "vertical" : "horizontal");
    assert.equal(await divider.getAttribute("aria-valuemin"), "0");
    assert.equal(await divider.getAttribute("aria-valuemax"), "100");
    assert.equal(await divider.getAttribute("aria-valuenow"), "50");
    assert.equal(await divider.evaluate((node) => node.tabIndex), 0);

    await c.page.locator(".tabview.active .pane").nth(1).locator(".phead button").first().focus();
    await c.page.keyboard.press("Shift+Tab");
    assert.equal(await c.page.evaluate(() => document.activeElement?.getAttribute("role")), "separator");
    await assertAccessible(c.page, `split-divider-${orientation}-focused`);
    const axisKeys = orientation === "row" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    const otherKeys = orientation === "row" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
    await c.page.keyboard.press(axisKeys[1]);
    assert.equal(await divider.getAttribute("aria-valuenow"), "53");
    assert.equal(await c.page.evaluate(() => document.activeElement?.getAttribute("role")), "separator");
    await c.page.keyboard.press(axisKeys[0]);
    assert.equal(await divider.getAttribute("aria-valuenow"), "50");
    for (const key of otherKeys) await c.page.keyboard.press(key);
    assert.equal(await divider.getAttribute("aria-valuenow"), "50");

    const measureBounds = () =>
      divider.evaluate((node) => {
        const split = node.parentElement;
        const rect = split.getBoundingClientRect();
        const span = (node.getAttribute("aria-orientation") === "vertical" ? rect.width : rect.height) - 8;
        return { rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, span };
      });
    const bounds = await measureBounds();
    const min = 120 / bounds.span;
    const dragTo = async (share, measured = bounds) => {
      const bar = await divider.boundingBox();
      assert.ok(bar);
      await c.page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
      await c.page.mouse.down();
      const x =
        orientation === "row" ? measured.rect.x + measured.span * share + 4 : measured.rect.x + measured.rect.width / 2;
      const y =
        orientation === "col"
          ? measured.rect.y + measured.span * share + 4
          : measured.rect.y + measured.rect.height / 2;
      await c.page.mouse.move(x, y);
      await c.page.mouse.up();
    };
    await dragTo(0.62);
    const afterDrag = Number(await divider.getAttribute("aria-valuenow"));
    assert.ok(afterDrag > 58 && afterDrag < 66, `intermediate drag ratio ${afterDrag}`);
    await dragTo(-0.2);
    assert.ok(Math.abs(Number(await divider.getAttribute("aria-valuenow")) - min * 100) < 1);
    await dragTo(1.2);
    assert.ok(Math.abs(Number(await divider.getAttribute("aria-valuenow")) - (1 - min) * 100) < 1);

    const cdp = await c.page.context().newCDPSession(c.page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    const touchBounds = await measureBounds();
    const touchMin = 120 / touchBounds.span;
    const touchDrag = async (edge, share) => {
      const bar = await divider.boundingBox();
      assert.ok(bar);
      const start =
        orientation === "row"
          ? { x: edge === "before" ? bar.x - 7 : bar.x + bar.width + 7, y: bar.y + bar.height / 2 }
          : { x: bar.x + bar.width / 2, y: edge === "before" ? bar.y - 7 : bar.y + bar.height + 7 };
      assert.equal(
        await c.page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".divider")), start),
        true,
      );
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...start, id: 1 }] });
      const end =
        orientation === "row"
          ? { x: touchBounds.rect.x + share * touchBounds.span + 4, y: start.y }
          : { x: start.x, y: touchBounds.rect.y + share * touchBounds.span + 4 };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...end, id: 1 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    await touchDrag("before", touchMin);
    assert.ok(Math.abs(Number(await divider.getAttribute("aria-valuenow")) - touchMin * 100) < 1);
    await touchDrag("after", 1 - touchMin);
    assert.ok(Math.abs(Number(await divider.getAttribute("aria-valuenow")) - (1 - touchMin) * 100) < 1);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp.detach();

    const mouseBounds = await measureBounds();
    await dragTo(0.56, mouseBounds);
    await c.page.locator(".tabview.active .pane").nth(1).locator(".phead button").first().focus();
    await c.page.keyboard.press("Shift+Tab");
    assert.equal(await c.page.evaluate(() => document.activeElement?.getAttribute("role")), "separator");
    await divider.focus();
    const focusPaint = await divider.evaluate((node) => {
      const { outlineStyle, outlineWidth, outlineOffset, boxShadow } = getComputedStyle(node);
      return { outlineStyle, outlineWidth, outlineOffset, boxShadow };
    });
    assert.equal(focusPaint.outlineStyle, "solid");
    assert.ok(Number.parseFloat(focusPaint.outlineWidth) > 0);
    assert.ok(Number.parseFloat(focusPaint.outlineOffset) < 0);
    assert.equal(focusPaint.boxShadow, "none");
    await c.page.keyboard.press(axisKeys[1]);
    await c.page.keyboard.press(axisKeys[1]);
    const saved = Number(await divider.getAttribute("aria-valuenow"));
    await c.shot(`${orientation}-focused-light`);
    await assertAccessible(c.page, `split-divider-${orientation}-resized`);
    await c.page.emulateMedia({ colorScheme: "dark" });
    await divider.focus();
    await c.shot(`${orientation}-focused-dark`);
    await assertAccessible(c.page, `split-divider-${orientation}-dark-focused`);
    await c.page.emulateMedia({ colorScheme: "light" });

    const resizedPane = c.page.locator(".tabview.active .pane").nth(1);
    await resizedPane.locator(".xterm").click();
    await focusTerminal(c.page);
    await settleTerminal(resizedPane);
    const marker = `S60-${orientation.toUpperCase()}`;
    await fillTerminal(resizedPane, marker);
    await settleTerminal(resizedPane);
    const row = await measureLastRow(resizedPane);
    assert.ok(row.lastRowText.includes(marker));
    assert.ok(row.lastRowBottom <= row.innerBottom + 0.01, JSON.stringify(row));
    await c.page.reload();
    await c.page.getByRole("separator", { name: "resize panes" }).waitFor();
    const restored = c.page.getByRole("separator", { name: "resize panes" });
    assert.equal(Number(await restored.getAttribute("aria-valuenow")), saved);
    await assertAccessible(c.page, `split-divider-${orientation}-restored`);
    await c.shot(`${orientation}-restored-light`);
    await c.page.emulateMedia({ colorScheme: "dark" });
    await assertAccessible(c.page, `split-divider-${orientation}-restored-dark`);
    await c.shot(`${orientation}-restored-dark`);
    await c.page.emulateMedia({ colorScheme: "light" });

    await c.page.setViewportSize({ width: 680, height: 720 });
    await restored.focus();
    const target = await restored.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node, "::after");
      return {
        width: rect.width,
        height: rect.height,
        thickness: node.getAttribute("aria-orientation") === "vertical" ? rect.width : rect.height,
        hitWidth: Number.parseFloat(style.width),
        hitHeight: Number.parseFloat(style.height),
      };
    });
    assert.equal(target.thickness, 8);
    assert.ok((orientation === "row" ? target.hitWidth : target.width) >= 24);
    assert.ok((orientation === "row" ? target.height : target.hitHeight) >= 24);
    const geometry = await restored.evaluate((node) => {
      const horizontal = node.getAttribute("aria-orientation") === "vertical";
      const first = node.previousElementSibling.getBoundingClientRect();
      const second = node.nextElementSibling.getBoundingClientRect();
      const a = horizontal ? first.width : first.height;
      const b = horizontal ? second.width : second.height;
      return a / (a + b);
    });
    assert.ok(Math.abs(geometry - saved / 100) < 0.01, `rendered ratio ${geometry}, saved ${saved}`);
    await c.shot(`${orientation}-narrow-light`);
    await assertAccessible(c.page, `split-divider-${orientation}-narrow`);
    await c.page.emulateMedia({ colorScheme: "dark" });
    await c.shot(`${orientation}-narrow-dark`);
    await assertAccessible(c.page, `split-divider-${orientation}-narrow-dark`);
  });
}
