// Recording a shortcut's keys in the config editor (General > Keyboard shortcuts), on Linux.
//
// Acceptance criteria:
//  1. Keyboard only: Enter opens the section and starts a recording on a row's button. Esc cancels, and the
//     dialog and focus stay. Tab and Shift+Tab cancel and move focus. Backspace and Delete unbind. Reset
//     goes back to the default, and a file with nothing changed cannot be saved.
//  2. A new key for an app shortcut is saved for this platform and acts at once, with no restart.
//  3. While recording, keys the main process runs (Ctrl+Q, zoom) are recorded instead. A clash names the
//     other shortcut on both rows. However the recording ends, main's keys work again.
//  4. A protected key is explained on its row and announced, nothing is saved (even by Ctrl+S), and
//     "1 problem" moves focus to the row. Reset says so too when it brings back a key that is taken.
//  5. A check that comes back while a key is being recorded leaves the recording as it is.
//  6. A main shortcut says it applies after a restart; an app shortcut given a key main still has says it
//     has no key until then.
//  7. In a browser, main's shortcuts say they work in the desktop app only, and recording works.
//  8. A row keeps its height while recording, however long its keys, so one click on another row's keys
//     starts recording there.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import {
  button,
  captureButton,
  dialog,
  launch,
  openEditor,
  openShortcuts,
  openWith,
  option,
  record,
  reset,
  saved,
  saveEnabled,
  shortcutRow,
  shows,
  textOf,
} from "./config-editor-kit.mjs";
import { until } from "./flows.mjs";
import { pressNativeKey } from "./harness.mjs";

/** @type {import("./flows.mjs").Cockpit} */
let c;
before(async () => {
  c = await launch();
});
after(async () => {
  await c?.close();
});
beforeEach(reset);

const press = (/** @type {string} */ key) => c.page.keyboard.press(key);
const said = () => textOf(dialog().locator(".ce-keybindings [role=status]"));
const focused = (/** @type {import("playwright-core").Locator} */ locator) =>
  locator.evaluate((element) => element === document.activeElement);
const zoomLevel = () =>
  c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getZoomLevel());
const errors = (/** @type {string} */ id) => shortcutRow(id).locator(".ce-error").allTextContents();

test("keyboard only: record, cancel, leave, unbind and reset", async () => {
  await openEditor();
  await option(/General/).click();
  const summary = dialog().locator("summary", { hasText: "Keyboard shortcuts" });
  await summary.focus();
  await press("Enter");
  await press("Tab");
  assert.equal(await focused(captureButton("new-tab")), true, "the first row is the next stop");

  await press("Enter");
  await shows("new-tab", "Press a key…");
  assert.equal(await said(), "Press a key for New Tab. Escape cancels.");
  await press("Escape");
  await shows("new-tab", "Ctrl+Shift+T");
  assert.equal(await said(), "Capture cancelled.");
  const hint = shortcutRow("new-tab").getByText("Press a key. Esc cancels.");
  assert.equal(await hint.isVisible(), false, "the hint is for a recording only");
  assert.equal(await dialog().isVisible(), true, "Esc did not close the editor");
  assert.equal(await focused(captureButton("new-tab")), true);

  await record("new-note");
  await press("Shift+Tab");
  await shows("new-note", "Ctrl+Shift+N");
  assert.equal(await focused(captureButton("new-note")), false, "Shift+Tab moved on");
  await record("new-note");
  await press("Tab");
  await shows("new-note", "Ctrl+Shift+N");
  const unbind = shortcutRow("new-note").getByRole("button", { name: "Unbind New Scratch Note" });
  assert.equal(await focused(unbind), true, "Tab moved to the row's next enabled button (Reset has nothing to reset)");
  assert.equal(await button("Save").isDisabled(), true, "nothing changed yet");

  await record("new-note");
  await press("Backspace");
  await shows("new-note", "Not bound");
  assert.equal(await said(), "New Scratch Note: Not bound.");
  assert.equal(await unbind.isDisabled(), true);
  const resetNote = shortcutRow("new-note").getByRole("button", { name: "Reset New Scratch Note" });
  await resetNote.focus();
  await press("Enter");
  await shows("new-note", "Ctrl+Shift+N");
  assert.equal(await said(), "New Scratch Note: Ctrl+Shift+N.");
  assert.equal(await focused(captureButton("new-note")), true, "Reset disabled itself; focus is on the row");
  assert.equal(await saveEnabled(), false, "back to the file as it was");

  await record("new-note");
  await press("Delete");
  await shows("new-note", "Not bound");
  await resetNote.click();
  await unbind.click();
  await shows("new-note", "Not bound");
  assert.equal(await said(), "New Scratch Note: Not bound.");
  assert.equal(await focused(captureButton("new-note")), true);
  assert.equal(await saveEnabled(), true);
});

test("a new key for an app shortcut is saved for this platform and acts at once", async () => {
  await openWith({ "new-note": { mac: "Command+Alt+K" } });
  await record("new-note");
  await pressNativeKey(c.app, "Control+Alt+K");
  await shows("new-note", "Ctrl+Alt+K");
  assert.equal(await said(), "New Scratch Note: Ctrl+Alt+K.");
  assert.equal(await saveEnabled(), true);
  await button("Save").click();
  await until("the save", () => saved().keybindings["new-note"].linux);
  assert.deepEqual(saved().keybindings, { "new-note": { mac: "Command+Alt+K", linux: "Control+Alt+K" } });
  await button("Close").click();
  await dialog().waitFor({ state: "hidden" });
  const notes = c.page.locator("textarea.note-text");
  const before = await notes.count();
  await until("the new key to open a note", async () => {
    await pressNativeKey(c.app, "Control+Alt+K");
    return (await notes.count()) > before;
  });
});

test("the main process's keys are recorded, not run; a clash is on both rows", async () => {
  await openWith({});
  await record("reload");
  await pressNativeKey(c.app, "Control+Q");
  await shows("reload", "Ctrl+Q");
  assert.deepEqual(await errors("reload"), ['"Control+Q" is already used by Quit']);
  assert.deepEqual(await errors("quit"), ['Reload also uses "Control+Q"']);
  assert.equal(await said(), 'Reload: "Control+Q" is already used by Quit. Save is blocked.');
  assert.equal(await saveEnabled(), false);

  await record("zoom-reset");
  await pressNativeKey(c.app, "Control+=");
  await shows("zoom-reset", "Ctrl+=");
  assert.equal(await zoomLevel(), 0, "recorded, not run");
});

test("the page's own shortcuts are recorded, not run", async () => {
  await openWith({});
  const notes = await c.page.locator("textarea.note-text").count();
  await record("new-tab");
  await press("Control+Shift+N");
  await shows("new-tab", "Ctrl+Shift+N");
  assert.equal(await c.page.locator("textarea.note-text").count(), notes, "no note was opened");
});

/**
 * Main's own keys act again: zoom in, and back. Pressed until it does: this test's keys go straight to main and
 * can overtake the page's message that the recording ended, which a person's cannot.
 */
async function mainKeysWork(/** @type {string} */ after) {
  await until(`Ctrl+= to zoom ${after}`, async () => {
    await pressNativeKey(c.app, "Control+=");
    return ((await zoomLevel()) ?? 0) > 0;
  });
  await until("Ctrl+0 to reset the zoom", async () => {
    await pressNativeKey(c.app, "Control+0");
    return (await zoomLevel()) === 0;
  });
}
const reload = async () => {
  await c.page.reload();
  await c.page.locator("#treelist .noderow").first().waitFor();
};

test("main's keys work again however the recording ends", async () => {
  await openWith({});
  await record("new-note");
  await pressNativeKey(c.app, "Control+Alt+K");
  await shows("new-note", "Ctrl+Alt+K");
  await mainKeysWork("after a key was recorded");

  await record("new-note");
  await dialog().locator(".ce-detail-title").click();
  await shows("new-note", "Ctrl+Alt+K");
  await mainKeysWork("after a click elsewhere");

  // A press that leaves focus alone (on a scrollbar), then focus moving without a press.
  await record("new-note");
  await dialog().locator(".ce-detail-body").dispatchEvent("pointerdown");
  await shows("new-note", "Ctrl+Alt+K");
  await record("new-note");
  await captureButton("new-tab").focus();
  await shows("new-note", "Ctrl+Alt+K");
  await mainKeysWork("after focus moved");

  await record("new-note");
  await reload();
  await mainKeysWork("after a reload");
});

test("a rebuilt form or a closed editor ends a recording by itself, with no focus loss reported", async () => {
  await openWith({});
  await c.page.evaluate(() => {
    // As in a browser that says nothing when a focused element goes away.
    window.addEventListener("blur", (event) => event.stopImmediatePropagation(), true);
  });
  try {
    await shortcutRow("new-tab").getByRole("button", { name: "Unbind New Tab" }).click();
    await record("new-note");
    await button("Revert").evaluate((b) => b instanceof HTMLElement && b.click()); // without moving focus first
    await shows("new-tab", "Ctrl+Shift+T");
    await mainKeysWork("after the form was rebuilt");

    await record("new-note");
    await dialog().evaluate((d) => d instanceof HTMLDialogElement && d.close());
    await dialog().waitFor({ state: "hidden" });
    await mainKeysWork("after the editor closed");
  } finally {
    await reload();
  }
});

test("a click starts a recording even where it does not focus the button, and one recording ends another", async () => {
  await openWith({});
  const click = (/** @type {string} */ id) => captureButton(id).evaluate((b) => b instanceof HTMLElement && b.click()); // as Safari does: no focus
  await click("new-tab");
  await shows("new-tab", "Press a key…");
  assert.equal(await focused(captureButton("new-tab")), true);
  await click("new-note");
  await shows("new-note", "Press a key…");
  await shows("new-tab", "Ctrl+Shift+T");
  await press("Control+Alt+K");
  await shows("new-note", "Ctrl+Alt+K");
  await shows("new-tab", "Ctrl+Shift+T");

  // Pressing the button that is recording changes nothing, and leaves nothing behind once it ends.
  await record("new-note");
  await captureButton("new-note").dispatchEvent("pointerdown");
  assert.equal(await textOf(captureButton("new-note")), "Press a key…");
  await click("new-note");
  await captureButton("new-tab").focus();
  await shows("new-note", "Ctrl+Alt+K");
  await captureButton("new-note").focus();
  await press("j");
  assert.equal(await textOf(captureButton("new-note")), "Ctrl+Alt+K", "not recording any more");
});

test("a protected key is explained, announced and not saved, and the footer leads to it", async () => {
  await openWith({});
  await record("new-note");
  await press("Control+s");
  await shows("new-note", "Ctrl+S");
  const [problem = "", ...others] = await errors("new-note");
  assert.match(problem, /^"Control\+S" is a protected terminal key/);
  assert.deepEqual(others, []);
  const described = (await captureButton("new-note").getAttribute("aria-describedby")) ?? "";
  assert.match(await textOf(dialog().locator(`[id="${described}"]`)), /protected terminal key/);
  assert.match(await said(), /^New Scratch Note: "Control\+S" is a protected terminal key .*Save is blocked\.$/);
  assert.equal(await saveEnabled(), false);

  await record("new-note");
  await press("Control+c");
  await shows("new-note", "Ctrl+C");
  assert.equal(await saveEnabled(), false);
  assert.deepEqual(saved().keybindings, {}, "nothing was written");

  await button("Close").focus();
  await button("1 problem").click();
  assert.equal(await focused(captureButton("new-note")), true);
});

test("Reset announces the clash it brings back", async () => {
  await openWith({ "new-tab": { linux: "Control+Alt+J" }, "new-note": { linux: "Control+Shift+T" } });
  assert.equal(await dialog().locator(".ce-error").count(), 0);
  await shortcutRow("new-tab").getByRole("button", { name: "Reset New Tab" }).click();
  await shows("new-tab", "Ctrl+Shift+T");
  assert.equal(await said(), 'New Tab: New Scratch Note also uses "Control+Shift+T". Save is blocked.');
  assert.equal(await saveEnabled(), false);
});

test("a check that comes back mid-recording leaves the recording as it is", async () => {
  await openWith({});
  // Answers only when told to, so the recording is certain to be under way.
  let release = () => {};
  const held = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  const validate = (/** @type {URL} */ url) => url.pathname === "/api/config/validate";
  await c.page.route(validate, async (route) => {
    await held;
    await route.continue();
  });
  try {
    const asked = c.page.waitForRequest((request) => validate(new URL(request.url())));
    await shortcutRow("new-tab").getByRole("button", { name: "Unbind New Tab" }).click();
    await asked;
    await record("new-note");
    release();
    await until("the answer", async () => (await textOf(dialog().locator(".ce-status"))) === "Ready to save");
    assert.equal(await textOf(captureButton("new-note")), "Press a key…");
    const described = (await captureButton("new-note").getAttribute("aria-describedby")) ?? "";
    assert.equal(await textOf(dialog().locator(`[id="${described}"]`)), "Press a key. Esc cancels.");
    await press("Control+Alt+K");
    await shows("new-note", "Ctrl+Alt+K");
  } finally {
    release();
    await c.page.unroute(validate);
  }
});

test("one click on another row's keys ends this recording and starts that one", async () => {
  const height = async () => (await shortcutRow("quit").boundingBox())?.height;
  const long = { quit: { linux: "Control+Super+Alt+Shift+PageDown" } }; // wider than the button's least width
  try {
    const cases = [1280, 390].flatMap((width) => [{}, long].map((keys) => ({ width, keys })));
    for (const { width, keys } of cases) {
      await c.page.setViewportSize({ width, height: 800 });
      await openWith(keys); // opened at this width: below 720px the editor shows one pane at a time
      const next = await shortcutRow("quit").evaluate((row) => {
        const rows = [...(row.closest(".ce-keybindings")?.querySelectorAll(".ce-key") ?? [])];
        return rows[rows.indexOf(row) + 1]?.getAttribute("data-id") ?? "";
      });
      assert.notEqual(next, "", "a row follows Quit");
      for (const at of [0.5, 0.85]) {
        await captureButton(next).scrollIntoViewIfNeeded();
        const idle = await height();
        await record("quit");
        const recording = await height();
        if (at === 0.5) await c.shot(`recording-${width}${keys === long ? "-long" : ""}`);
        const box = await captureButton(next).boundingBox();
        assert.ok(box);
        await c.page.mouse.click(box.x + box.width / 2, box.y + box.height * at);
        await shows(next, "Press a key…");
        assert.equal(recording, idle, `Quit's row height while recording, ${width}px`);
        await press("Escape");
      }
      await dialog().evaluate((d) => d instanceof HTMLDialogElement && d.close());
      await dialog().waitFor({ state: "hidden" });
    }
  } finally {
    await c.page.setViewportSize({ width: 1280, height: 800 });
  }
});

const note = (/** @type {string} */ id, dlg = dialog()) => textOf(shortcutRow(id, dlg).locator(".ce-key-note"));

test("a row says what waits for a restart, and when a shortcut has no key until then", async () => {
  await openWith({ quit: { linux: "Control+Alt+J" } });
  for (const id of ["quit", "zoom-in", "paste", "show-shortcuts"]) {
    assert.equal(await note(id), "Applies after restart", id);
  }
  assert.equal(await note("new-note"), "", "an app shortcut applies on save");
  await shortcutRow("zoom-out").getByRole("button", { name: "Unbind Zoom Out" }).click();
  assert.equal(await said(), "Zoom Out: Not bound.");
  await record("new-note");
  await pressNativeKey(c.app, "Control+Q");
  await shows("new-note", "Ctrl+Q");
  assert.deepEqual(await errors("new-note"), [], "Quit has moved, so it is free after the restart");
  assert.equal(await note("new-note"), "No key until restart: Quit has it until then");
  assert.equal(await said(), "New Scratch Note: Ctrl+Q. No key until restart: Quit has it until then.");
  await shortcutRow("new-note").scrollIntoViewIfNeeded();
  await c.shot("held-until-restart");
  assert.equal(await saveEnabled(), true, "a wait, not a problem");
});

test("in a browser: main's shortcuts are for the desktop app, and recording works", async () => {
  const opening = c.app.waitForEvent("window");
  await c.app.evaluate(({ BrowserWindow }) => {
    const [main] = BrowserWindow.getAllWindows();
    // No preload, so the page behaves as it does in a browser.
    new BrowserWindow({ width: 1000, height: 700 }).loadURL(main?.webContents.getURL() ?? "");
  });
  const page = await opening;
  try {
    await page.locator("#treelist .noderow").first().waitFor(); // the page has started: the gear works
    await page.locator("#treeconfig").click();
    const dlg = page.getByRole("dialog", { name: "Launchers" });
    await openShortcuts(dlg);
    assert.equal(await note("quit", dlg), "Works in the desktop app only. Applies after restart.");
    assert.equal(await note("new-note", dlg), "");
    const capture = captureButton("new-note", dlg);
    await capture.click();
    await page.keyboard.press("Control+Alt+K");
    await until("the key to be recorded", async () => (await textOf(capture)) === "Ctrl+Alt+K");
    await page.screenshot({ path: "test-results/keybindings-capture/browser.png" });
  } finally {
    await c.app.evaluate(({ BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id);
      for (const extra of windows.slice(1)) extra.destroy();
    });
  }
});
