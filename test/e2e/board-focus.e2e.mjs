// Focus rings on the squad board follow how the operator got there, like the rest of the app:
// - Clicking the Squad board tab with the mouse leaves the pane title and rows without a ring.
// - Showing the board with its shortcut (Ctrl+Shift+O) puts a visible ring on the pane title (keyboard focus stays visible).
// - A mouse click on a ticket row leaves no ring; keyboard focus on a row shows one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { board, cwResponse, ticket } from "../board-fixtures.mjs";
import { boardPollState } from "./board-kit.mjs";
import { openShell, until } from "./flows.mjs";
import { focusTerminal, launchCockpit } from "./harness.mjs";

const ringState = (locator) =>
  locator.evaluate((el) => ({
    focused: el === document.activeElement,
    outline: getComputedStyle(el).outlineStyle,
  }));

async function boardTab(t, tickets) {
  const c = await launchCockpit({ workspaceDirs: ["alpha"], launchers: [{ id: "sh", label: "Shell", command: null }] });
  t.after(() => c.close());
  const { page } = c;
  await page.route("**/api/cw?*", (route) => route.fulfill({ json: cwResponse(board({ tickets })) }));
  await page.route("**/api/board-art/index.json?*", (route) => route.fulfill({ status: 503 }));
  await until("publication before reveal", async () => (await boardPollState(page)).instanceId === "instance-a");
  await openShell(c, "alpha");
  await page.locator("#addtab").click();
  await page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  await page.locator(".squad-board h2").waitFor();
  return c;
}

test("a mouse-activated board tab shows no ring on the pane title; a keyboard activation does", async (t) => {
  const c = await boardTab(t, []);
  const { page } = c;
  const title = page.locator(".squad-board h2");
  const tabs = page.locator("#tabs .tab");
  const board = tabs.filter({ hasText: "Squad board" });
  await tabs.first().click();
  await focusTerminal(page); // a terminal's text input hands :focus-visible to whatever a script focuses next
  await board.click();
  await until("title takes focus", async () => (await ringState(title)).focused);
  assert.deepEqual(await ringState(title), { focused: true, outline: "none" });
  await c.shot("board-focus-mouse");

  await tabs.first().click();
  await focusTerminal(page); // the terminal has taken focus, so the next activation is a clean switch
  await page.keyboard.press("Control+Shift+O");
  await until("title takes focus by keyboard", async () => (await ringState(title)).focused);
  const keyboard = await ringState(title);
  assert.equal(keyboard.focused, true);
  assert.equal(keyboard.outline, "solid");
  await c.shot("board-focus-keyboard");
});

test("a clicked board row has no ring; a keyboard-focused row does", async (t) => {
  const c = await boardTab(t, [ticket({ attempts: 9 })]);
  const { page } = c;
  const row = page.locator(".squad-board .board-row").first();
  await row.waitFor();
  await row.click();
  assert.deepEqual(await ringState(row), { focused: true, outline: "none" });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await row.evaluate((el) => el === document.activeElement), true);
  const keyboard = await ringState(row);
  assert.equal(keyboard.outline, "solid");
  await c.shot("board-focus-row-keyboard");
});
