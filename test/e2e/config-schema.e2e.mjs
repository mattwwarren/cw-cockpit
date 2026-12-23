// The schema-driven General form, its Advanced group and the environment-override marker.
//
// Acceptance criteria:
//  - General is built from config.schema.json: a setting there is a field here (cw feed poll interval and
//    cw scheduler tick, in a collapsed Advanced group), with the schema's label, hint and limits.
//  - Editing an Advanced value saves it as a number, and it is still there when the editor is reopened;
//    clearing it removes the key (the placeholder shows the default it falls back to).
//  - A value out of range is explained on its own field, nothing is saved, and the Advanced group opens
//    by itself so the problem is never hidden.
//  - A setting an environment variable overrides carries a marker beside its label: a button that is
//    reachable by keyboard, named in words, and whose detail (the variable, its value, that it wins over
//    the saved value) shows on hover and on focus and goes away with Escape without closing the editor.
//    A setting no variable overrides has no marker.
//  - The collapsed form, the opened group and the marker's detail all pass the axe scan.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const read = (/** @type {Cockpit} */ c) => JSON.parse(readFileSync(c.configPath, "utf8"));

/** Opens the launcher editor on General. */
async function general(/** @type {Cockpit} */ c) {
  await c.page.locator("#treeconfig").click();
  const dialog = c.page.getByRole("dialog", { name: "Launchers" });
  await dialog.locator(".ce-item-name", { hasText: "General" }).first().click();
  return {
    dialog,
    advanced: dialog.locator("details.ce-advanced").filter({ has: c.page.locator("summary", { hasText: "Advanced" }) }),
    summary: dialog.locator("details.ce-advanced > summary").filter({ hasText: "Advanced" }),
    interval: dialog.getByLabel("cw feed poll interval (seconds)", { exact: true }),
    tick: dialog.getByLabel("cw scheduler tick (seconds)", { exact: true }),
    save: dialog.getByRole("button", { name: "Save", exact: true }),
    close: dialog.getByRole("button", { name: "Close", exact: true }),
  };
}

test("Advanced settings come from the schema: collapsed, saved as numbers, cleared to the default, validated", async () => {
  const c = await launchCockpit();
  try {
    const g = await general(c);
    await g.summary.waitFor();
    assert.equal(await g.advanced.evaluate((d) => d instanceof HTMLDetailsElement && d.open), false, "collapsed");
    assert.equal(await g.interval.isVisible(), false, "its fields are hidden until opened");
    await g.summary.scrollIntoViewIfNeeded();
    await c.shot("advanced-collapsed");
    await assertAccessible(c.page, "General, Advanced collapsed");

    await g.summary.focus();
    await c.page.keyboard.press("Enter"); // a native disclosure: the keyboard opens it
    await g.interval.waitFor();
    assert.equal(await g.interval.getAttribute("placeholder"), "20", "the default is the placeholder");
    assert.equal(await g.tick.getAttribute("placeholder"), "30");
    assert.match(
      (await g.dialog.locator(`#${await g.interval.getAttribute("id")}-hint`).textContent()) ?? "",
      /COCKPIT_CW_INTERVAL_S takes precedence/,
      "the hint is the schema's description",
    );
    assert.equal(await g.dialog.locator(".ce-env-mark").count(), 0, "no variable is set: no marker");
    await g.tick.scrollIntoViewIfNeeded();
    await c.shot("advanced-open");
    await assertAccessible(c.page, "General, Advanced open");

    await g.interval.fill("2");
    await until("the problem", async () => (await g.interval.getAttribute("aria-invalid")) === "true");
    const errors = (await g.dialog.locator(`#${await g.interval.getAttribute("id")}-errors`).textContent()) ?? "";
    assert.match(errors, /whole number from 5 to 3600/);
    assert.equal(await g.save.isDisabled(), true, "nothing is saved while a value is out of range");
    await g.interval.scrollIntoViewIfNeeded();
    await c.shot("advanced-invalid");
    await assertAccessible(c.page, "General, Advanced invalid");

    await g.interval.fill("45");
    await g.tick.fill("60");
    await until("valid", () => g.save.isEnabled());
    await g.save.click();
    await until("saved", () => read(c).cwFeedIntervalSeconds === 45);
    assert.deepEqual(
      [read(c).cwFeedIntervalSeconds, read(c).cwTickSeconds],
      [45, 60],
      "whole numbers are stored as numbers",
    );
    await g.close.click();

    const again = await general(c);
    assert.equal(await again.advanced.evaluate((d) => d instanceof HTMLDetailsElement && d.open), false);
    await again.summary.click();
    assert.equal(await again.interval.inputValue(), "45");
    await again.interval.fill("");
    await again.tick.fill("");
    await until("valid", () => again.save.isEnabled());
    await again.save.click();
    await until("cleared", () => !("cwFeedIntervalSeconds" in read(c)) && !("cwTickSeconds" in read(c)));
  } finally {
    await c.close();
  }
});

test("a problem inside the collapsed Advanced group opens it", async () => {
  const c = await launchCockpit();
  try {
    // A hand-written value the schema refuses: the editor opens on it, with the problem in view.
    writeFileSync(c.configPath, JSON.stringify({ ...read(c), cwTickSeconds: 0 }));
    const g = await general(c);
    await g.tick.waitFor({ timeout: 5000 });
    assert.equal(await g.advanced.evaluate((d) => d instanceof HTMLDetailsElement && d.open), true);
    assert.equal(await g.tick.getAttribute("aria-invalid"), "true");
    assert.equal(await g.tick.inputValue(), "0");
    await c.shot("advanced-opened-by-problem");
    await g.tick.fill("30");
    await until("valid", () => g.save.isEnabled());
  } finally {
    await c.close();
  }
});

test("a setting an environment variable overrides has a keyboard-reachable marker with the detail", async () => {
  const c = await launchCockpit({
    env: { COCKPIT_CW_INTERVAL_S: "12", COCKPIT_ART_URL: "https://art.example.test" },
  });
  try {
    const g = await general(c);
    const marks = g.dialog.locator(".ce-env-mark");
    const art = g.dialog.getByRole("button", { name: "Set by the environment variable COCKPIT_ART_URL" });
    await art.waitFor();
    assert.equal(
      await g.dialog.getByLabel("Art server URL", { exact: true }).inputValue(),
      "",
      "the saved value stays editable",
    );
    assert.equal(
      await g.summary.textContent().then((t) => /1 set by the environment/.test(t ?? "")),
      true,
      "Advanced says so while collapsed",
    );
    await g.summary.click();
    assert.equal(await marks.count(), 2, "the art server URL and the poll interval; not the tick");

    const tip = g.dialog.locator(".ce-env-tip").nth(1);
    assert.equal(await tip.isVisible(), false, "the detail is hidden until asked for");
    const mark = g.dialog.getByRole("button", { name: "Set by the environment variable COCKPIT_CW_INTERVAL_S" });
    // Keyboard: Tab from the field's own control order reaches the marker (it is a button before the input).
    // The last control of the General item before the Advanced group (the schema's last plain setting).
    await g.dialog.getByLabel("Keep awake", { exact: true }).focus();
    await c.page.keyboard.press("Tab"); // the Keyboard shortcuts summary
    await c.page.keyboard.press("Tab"); // the Advanced summary
    await c.page.keyboard.press("Tab"); // the first marker in it
    assert.equal(
      await c.page.evaluate(() => document.activeElement?.getAttribute("aria-label")),
      "Set by the environment variable COCKPIT_CW_INTERVAL_S",
    );
    await tip.waitFor();
    const tipText = (await tip.textContent()) ?? "";
    assert.match(tipText, /COCKPIT_CW_INTERVAL_S/);
    assert.match(tipText, /12/);
    assert.match(tipText, /overrides the value saved here/);
    const described = await mark.getAttribute("aria-describedby");
    assert.equal(await g.dialog.locator(`#${described}`).getAttribute("role"), "tooltip");
    await c.shot("env-marker-focus");
    await assertAccessible(c.page, "env marker detail (focus)");

    await c.page.keyboard.press("Escape"); // hides the detail, the editor stays
    await tip.waitFor({ state: "hidden" });
    assert.equal(await g.dialog.isVisible(), true, "Escape dismissed the detail only");
    assert.equal(
      await c.page.evaluate(() => document.activeElement?.className),
      "ce-env-mark",
      "focus stays on the marker",
    );

    await c.page.keyboard.press("Tab");
    await mark.hover();
    await tip.waitFor();
    await c.shot("env-marker-hover");
    await assertAccessible(c.page, "env marker detail (hover)");
    await g.dialog.locator(".ce-detail-title").hover(); // away from the marker and its detail
    await tip.waitFor({ state: "hidden" });

    // Dark scheme and a phone-width window: the detail stays inside the window and passes the scan.
    await c.page.emulateMedia({ colorScheme: "dark" });
    await c.page.setViewportSize({ width: 390, height: 844 });
    await g.dialog.locator(".ce-item-name", { hasText: "General" }).first().click(); // stacked: the list first
    await mark.focus();
    await tip.waitFor();
    const box = await tip.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390, "the detail fits the narrow window");
    await c.shot("env-marker-phone-dark");
    await assertAccessible(c.page, "env marker detail (phone, dark)");
  } finally {
    await c.close();
  }
});
