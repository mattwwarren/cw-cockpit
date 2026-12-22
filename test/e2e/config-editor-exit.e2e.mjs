// Leaving the app with unsaved config-editor changes (UX-CONVENTIONS.md "Config editor").
//
// Acceptance criteria:
//  - Quit (Ctrl+Q), Restart (Ctrl+Alt+R) and the window's Close button, with a config editor holding
//    unsaved changes, show the editor's "Discard changes?" question instead of leaving.
//  - Keep editing leaves the app running with the edit intact (and a cancelled restart does not
//    schedule a relaunch).
//  - Discard leaves the app.
//  - With nothing unsaved, Ctrl+Q still quits at once.
//  - A page that does not answer at all (wedged renderer) is left behind after about a second and
//    a half: Ctrl+Q always quits.
//  - Esc on the question means "keep editing": the app stays, the edit is intact, focus goes back to
//    where it was, and the next Ctrl+Q asks again.
//  - A request made right after an answer (click or Esc) puts a new question.
//  - An editor closed while the question is up answers "keep", so a waiting quit does not hang.
//  - A quit while the question opened by Close is up joins it: one question, and Discard leaves.

import assert from "node:assert/strict";
import { test } from "node:test";
import { sleep, until } from "./flows.mjs";
import { launchCockpit, pressNativeKey } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const LAUNCHERS = [{ id: "sh", label: "Shell", command: ["sh"] }];
const WEDGED_QUIT_BUDGET_MS = 6000; // the 1.5 s reply timeout plus slack for a busy renderer to be torn down

const EXIT_BUDGET_MS = 10_000; // a regression must fail the test, not hang the suite
const exited = (/** @type {Cockpit} */ c) => new Promise((resolve) => c.app.process().once("exit", resolve));
const within = (/** @type {Promise<unknown>} */ promise, /** @type {string} */ what) =>
  Promise.race([
    promise,
    sleep(EXIT_BUDGET_MS).then(() => Promise.reject(new Error(`${what} did not happen within ${EXIT_BUDGET_MS} ms`))),
  ]);
const stillRunning = (/** @type {Cockpit} */ c) => c.app.process().exitCode === null;
const askDialog = (/** @type {Cockpit} */ c) => c.page.getByRole("dialog", { name: "Discard changes?" });

/** Opens the launcher editor and makes an unsaved change. */
async function editSomething(/** @type {Cockpit} */ c) {
  await c.page.locator("#treeconfig").click();
  const editor = c.page.getByRole("dialog", { name: "Launchers" });
  await editor.getByRole("listbox").waitFor();
  await editor.getByRole("option", { name: /Shell/ }).click();
  await editor.getByLabel("Name", { exact: true }).fill("Edited, not saved");
  await editor.locator(".ce-dirty").waitFor();
  return editor;
}

/**
 * Waits for the question, then answers it by clicking the named button. `leaves`: the answer makes the
 * app quit, so the click may be cut short by the page going away (that is the outcome, not an error).
 */
async function answer(/** @type {Cockpit} */ c, /** @type {string} */ name, { leaves = false } = {}) {
  const ask = askDialog(c);
  await ask.waitFor();
  const click = ask.getByRole("button", { name, exact: true }).click();
  await (leaves
    ? click.catch((err) => (/has been closed/.test(String(err)) ? undefined : Promise.reject(err)))
    : click);
}

test("quit, restart and the Close button ask before throwing away unsaved changes", async () => {
  const c = await launchCockpit({ launchers: LAUNCHERS });
  try {
    // Restart would spawn a new app: replace relaunch with a counter the test can read.
    await c.app.evaluate(({ app }) => {
      /** @type {any} */ (globalThis).__relaunches = 0;
      app.relaunch = () => void (/** @type {any} */ (globalThis).__relaunches++);
    });
    const relaunches = () => c.app.evaluate(() => /** @type {any} */ (globalThis).__relaunches);
    const editor = await editSomething(c);

    await pressNativeKey(c.app, "Control+Q");
    await askDialog(c).waitFor();
    await c.shot("quit-asks");
    assert.ok(stillRunning(c), "the app waits for the answer");
    await answer(c, "Keep editing");
    await askDialog(c).waitFor({ state: "hidden" });
    assert.ok(stillRunning(c));
    assert.equal(await editor.getByLabel("Name", { exact: true }).inputValue(), "Edited, not saved");

    await pressNativeKey(c.app, "Control+Alt+R");
    await answer(c, "Keep editing");
    await askDialog(c).waitFor({ state: "hidden" });
    assert.equal(await relaunches(), 0, "a cancelled restart does not schedule a relaunch");
    assert.ok(stillRunning(c));

    // The question is reused when asked again while it is on screen.
    await pressNativeKey(c.app, "Control+Q");
    await askDialog(c).waitFor();
    await pressNativeKey(c.app, "Control+Q");
    assert.equal(await c.page.getByRole("dialog", { name: "Discard changes?" }).count(), 1);
    await answer(c, "Keep editing");
    await askDialog(c).waitFor({ state: "hidden" });

    await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
    await answer(c, "Keep editing");
    await askDialog(c).waitFor({ state: "hidden" });
    assert.ok(stillRunning(c), "closing the window asks too");

    // Restart then Discard: relaunch is scheduled and the app leaves.
    const gone = exited(c);
    await pressNativeKey(c.app, "Control+Alt+R");
    await answer(c, "Discard", { leaves: true });
    await within(gone, "the app exiting");
  } finally {
    await c.close();
  }
});

test("Esc on a quit question keeps the edit, and the next quit asks again", async () => {
  const c = await launchCockpit({ launchers: LAUNCHERS });
  try {
    const editor = await editSomething(c);
    const name = editor.getByLabel("Name", { exact: true });
    await pressNativeKey(c.app, "Control+Q");
    await askDialog(c).waitFor();
    await c.page.keyboard.press("Escape");
    await askDialog(c).waitFor({ state: "hidden" });
    assert.equal(await editor.isVisible(), true);
    assert.equal(await name.inputValue(), "Edited, not saved");
    assert.ok(stillRunning(c));
    assert.equal(await name.evaluate((el) => el === document.activeElement), true, "focus is back on Name");

    await pressNativeKey(c.app, "Control+Q");
    await answer(c, "Keep editing");
    await askDialog(c).waitFor({ state: "hidden" });
  } finally {
    await c.close();
  }
});

// The next two need the module's own functions: the timing cannot be produced by clicking. The URL is
// resolved against the app's entry script, so it is the same module instance the app runs.
const editorModule = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() => {
    const entry = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]'));
    return new URL("features/config-editor/index.js", entry.src).href;
  });

test("a request straight after an answer gets a new question", async () => {
  const c = await launchCockpit({ launchers: LAUNCHERS });
  try {
    await editSomething(c);
    const url = await editorModule(c);
    for (const how of ["click", "Escape"]) {
      const result = await within(
        c.page.evaluate(
          async ([moduleUrl, by]) => {
            const { askToDiscardForExit } = await import(moduleUrl);
            const open = () => [...document.querySelectorAll("dialog.ce dialog[open]")];
            const keep = () =>
              /** @type {HTMLButtonElement} */ (
                [...(open()[0]?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Keep editing")
              );
            const first = askToDiscardForExit();
            if (by === "click") keep().click();
            else open()[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            await 0;
            const second = askToDiscardForExit();
            const seen = { distinct: second !== first, open: open().length, first: await first };
            keep().click();
            return { ...seen, second: await second };
          },
          [url, how],
        ),
        `both questions being answered (${how})`,
      );
      assert.deepEqual(result, { distinct: true, open: 1, first: false, second: false }, how);
    }
  } finally {
    await c.close();
  }
});

test("a confirmed answer is settled once: the late close event does not pull focus back", async () => {
  const c = await launchCockpit({ launchers: LAUNCHERS });
  try {
    const focused = await c.page.evaluate(async () => {
      const entry = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]'));
      const { confirmDialog } = await import(new URL("core/confirm.js", entry.src).href);
      const [from, next] = ["from", "next"].map((id) => Object.assign(document.createElement("button"), { id }));
      document.body.append(from, next);
      from.focus();
      const asked = confirmDialog({ title: "Go on?", body: "Probe.", keepLabel: "No", confirmLabel: "Yes" });
      /** @type {HTMLButtonElement} */ (document.querySelector("dialog[open] .launch-values-danger")).click();
      await asked;
      next.focus(); // what a caller does with the answer, before the dialog's "close" task arrives
      await new Promise((r) => setTimeout(r, 100));
      return document.activeElement?.id;
    });
    assert.equal(focused, "next");
  } finally {
    await c.close();
  }
});

test("an editor closed while asking answers keep and removes the question", async () => {
  const c = await launchCockpit({ launchers: LAUNCHERS });
  try {
    await editSomething(c);
    const result = await c.page.evaluate(
      async (moduleUrl) => {
        const { askToDiscardForExit } = await import(moduleUrl);
        const asked = askToDiscardForExit();
        /** @type {HTMLDialogElement} */ (document.querySelector("dialog.ce")).close();
        const answer = await Promise.race([asked, new Promise((r) => setTimeout(() => r("timeout"), 3000))]);
        return { answer, open: document.querySelectorAll("dialog[open]").length };
      },
      await editorModule(c),
    );
    assert.deepEqual(result, { answer: false, open: 0 });
  } finally {
    await c.close();
  }
});

test("a quit joins the question opened by Close", async () => {
  const c = await launchCockpit({ launchers: LAUNCHERS });
  try {
    const editor = await editSomething(c);
    await editor.getByRole("button", { name: "Close", exact: true }).click();
    await askDialog(c).waitFor();
    await pressNativeKey(c.app, "Control+Q");
    await sleep(500); // the request reaches the page over IPC: nothing on screen says when
    assert.equal(await askDialog(c).count(), 1);
    assert.ok(stillRunning(c), "the quit waits for the answer");
    const gone = exited(c);
    await answer(c, "Discard", { leaves: true });
    await within(gone, "the app exiting");
  } finally {
    await c.close();
  }
});

test("Ctrl+Q with nothing unsaved quits without a question", async () => {
  const c = await launchCockpit({ launchers: LAUNCHERS });
  try {
    await c.page.locator("#treeconfig").click();
    await c.page.getByRole("dialog", { name: "Launchers" }).getByRole("listbox").waitFor();
    const gone = exited(c);
    await pressNativeKey(c.app, "Control+Q");
    await within(gone, "the app exiting");
  } finally {
    await c.close();
  }
});

test("a page that never answers does not stop Ctrl+Q", async () => {
  const c = await launchCockpit({ launchers: LAUNCHERS });
  try {
    await editSomething(c); // even with unsaved changes: a wedged page cannot be asked
    const gone = exited(c);
    // Wedge the renderer: its main thread is busy for far longer than the guard waits.
    c.page
      .evaluate(() => {
        const end = Date.now() + 60_000;
        while (Date.now() < end);
      })
      .catch(() => undefined); // the page goes away when the app quits
    // A probe that stays unanswered proves the busy loop has started (the page answers nothing).
    await until("the renderer to be wedged", () =>
      Promise.race([c.page.evaluate(() => false), sleep(300).then(() => true)]),
    );
    const started = Date.now();
    await pressNativeKey(c.app, "Control+Q");
    await Promise.race([
      gone,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Ctrl+Q did not quit a wedged page")), WEDGED_QUIT_BUDGET_MS),
      ),
    ]);
    assert.ok(Date.now() - started >= 1000, "the guard gave the page its chance to answer first");
  } finally {
    await c.close().catch(() => undefined);
  }
});
