// The squad board canvas is the main thing on the board, so it should be big:
// - In a normal window the canvas is taller than the old 22rem cap and spans the pane's content width.
// - It never grows taller than the pane's visible area, so the ticket list stays reachable by scrolling.
// - Growing or shrinking the window repaints the canvas at the new size (backing store follows).
// - A pick still lands on the creature after a resize, and a narrow viewport keeps the canvas inside the pane.
import assert from "node:assert/strict";
import { test } from "node:test";
import { board, cwResponse, ticket } from "../board-fixtures.mjs";
import { assertAccessible } from "./axe.mjs";
import { boardPollState } from "./board-kit.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

const OLD_CAP = 22 * 16;

test("the board canvas fills the pane, repaints on resize and still picks", async (t) => {
  const c = await launchCockpit();
  t.after(() => c.close());
  const { page } = c;
  await page.route("**/api/cw?*", (route) =>
    route.fulfill({ json: cwResponse(board({ tickets: [ticket({ attempts: 9 })] })) }),
  );
  await page.route("**/api/board-art/index.json?*", (route) => route.fulfill({ status: 503 }));
  await until("publication before reveal", async () => (await boardPollState(page)).instanceId === "instance-a");
  await page.locator("#addtab").click();
  await page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  const pane = page.locator(".squad-board");
  const canvas = pane.locator("canvas");
  const row = pane.locator(".board-row").filter({ hasText: "Ticket 63" });
  await row.waitFor();
  await canvas.waitFor({ timeout: 3000 });

  const measure = () =>
    page.evaluate(() => {
      const body = document.querySelector(".squad-board .board-body");
      const cv = /** @type {HTMLCanvasElement} */ (document.querySelector(".squad-board canvas"));
      const style = getComputedStyle(body);
      const inner = {
        width: body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        height: body.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
      };
      const rect = cv.getBoundingClientRect();
      return {
        inner,
        width: rect.width,
        height: rect.height,
        backing: { width: cv.width, height: cv.height, dpr: devicePixelRatio },
        overflowX: body.scrollWidth > body.clientWidth,
      };
    });
  const settled = async (label, ok) => {
    await until(label, async () => ok(await measure()));
    return measure();
  };

  const large = await settled("canvas takes the pane", (m) => m.height > OLD_CAP);
  assert.ok(
    Math.abs(large.width - large.inner.width) <= 1,
    `canvas spans the pane: ${large.width} vs ${large.inner.width}`,
  );
  assert.ok(
    large.height <= large.inner.height + 1,
    `canvas fits the visible area: ${large.height} vs ${large.inner.height}`,
  );
  assert.equal(large.overflowX, false);
  await until("backing store follows layout", async () => {
    const m = await measure();
    return m.backing.width === Math.round(m.width * Math.min(2, m.backing.dpr));
  });
  await assertAccessible(page, "board-size-large");
  await c.shot("board-size-large");

  // Picking maps through the resized canvas: the fallback creature sits at logical (57, 192).
  const pick = async () => {
    const box = await canvas.boundingBox();
    const scale = Math.min(box.width / 640, box.height / 360);
    await canvas.click({
      position: { x: (box.width - 640 * scale) / 2 + 57 * scale, y: (box.height - 360 * scale) / 2 + 192 * scale },
    });
  };
  await pick();
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  await row.click();
  assert.equal(await row.getAttribute("aria-expanded"), "false");

  // Shrink the window: the canvas follows, repaints at the new backing size and still picks.
  const win = await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize());
  await c.app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    [Math.round(win[0] * 0.7), Math.round(win[1] * 0.8)],
  );
  const small = await settled("canvas shrinks with the window", (m) => m.width < large.width - 50);
  assert.ok(small.height <= small.inner.height + 1);
  await until("backing store repainted at the new size", async () => {
    const m = await measure();
    return m.backing.width === Math.round(m.width * Math.min(2, m.backing.dpr));
  });
  await pick();
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  await row.click();
  await c.shot("board-size-shrunk");

  // Phone width: the canvas stays inside the pane and the list is still reachable.
  await page.setViewportSize({ width: 390, height: 844 });
  const narrow = await settled("canvas fits a phone width", (m) => m.width > 0 && m.width <= 390);
  assert.equal(narrow.overflowX, false);
  assert.ok(narrow.height >= 150, `canvas stays usable when narrow: ${narrow.height}`);
  await row.scrollIntoViewIfNeeded();
  assert.equal(await row.isVisible(), true);
  await pick();
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  await c.shot("board-size-narrow");
});
