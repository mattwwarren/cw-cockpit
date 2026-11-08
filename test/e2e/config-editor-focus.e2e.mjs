// Config editor: focus and announcements that depend on the layout and on repeated states.
// (The criteria for the rest of the editor are listed in config-editor.e2e.mjs.)
//
// Acceptance criteria:
//  - In the stacked (narrow) layout the list is hidden while a form shows; Revert disables itself,
//    and focus must land on something visible in the editor (the form's heading), not on the page.
//  - The footer's screen-reader status says a result again when it comes back after a transient
//    state: "1 problem", an edit that leaves it invalid, "1 problem" again is announced twice.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { button, dialog, field, launch, openEditor, option, reset } from "./config-editor-kit.mjs";
import { until } from "./flows.mjs";

/** @type {import("./flows.mjs").Cockpit} */
let c;
before(async () => {
  c = await launch();
});
after(async () => {
  await c?.close();
});
beforeEach(reset);

const status = () => dialog().locator(".ce-foot [role=status]");
const focusInfo = () =>
  c.page.evaluate(() => {
    const node = document.activeElement;
    return {
      inDialog: !!node?.closest("dialog[open]"),
      visible: node instanceof HTMLElement && node.getClientRects().length > 0,
      disabled: node instanceof HTMLButtonElement && node.disabled,
      text: node?.textContent?.trim().slice(0, 40) ?? "",
    };
  });

test("Revert in the stacked layout leaves focus on a visible control in the editor", async () => {
  await c.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.unmaximize();
    win?.setSize(600, 800);
  });
  await until("the window to be narrow", async () => (await c.page.evaluate(() => window.innerWidth)) <= 640);
  await openEditor();
  await option(/Alternate/).click();
  assert.equal(await dialog().getByRole("listbox").isVisible(), false, "precondition: the list is hidden");
  await field("Name").fill("Changed");
  await until("Revert to enable", () => button("Revert").isEnabled());
  await button("Revert").click();
  await until("Revert to apply", async () => (await field("Name").inputValue()) === "Alternate");
  const focus = await focusInfo();
  assert.ok(focus.inDialog && focus.visible && !focus.disabled, `focus was lost: ${JSON.stringify(focus)}`);
  await c.shot("narrow-after-revert");
  await button("Close").click();
});

test("a result that comes back after an edit is announced again", async () => {
  await openEditor();
  await option(/Alternate/).click();
  await field("Program").fill("");
  await until("the first announcement", async () => (await status().textContent()) === "1 problem");
  // Record every change to the live region, so a repeat of the same words shows up as a change.
  await status().evaluate((node) => {
    /** @type {string[]} */
    const log = [];
    /** @type {any} */ (window).__announced = log;
    new MutationObserver(() => log.push(node.textContent ?? "")).observe(node, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  // Still invalid after this edit, so the footer goes "Checking…" and back to "1 problem".
  await field("Name").fill("Alternate two");
  await until("the result to come back", async () => {
    const log = await c.page.evaluate(() => /** @type {string[]} */ (/** @type {any} */ (window).__announced));
    return log.includes("1 problem");
  });
  const log = await c.page.evaluate(() => /** @type {string[]} */ (/** @type {any} */ (window).__announced));
  assert.deepEqual(
    log.filter((text) => text !== ""),
    ["1 problem"],
    "the problem count was announced again after the edit",
  );
});
