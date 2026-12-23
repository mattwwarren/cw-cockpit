// main-actions.mjs run(): the page can ask main to run a registry action by id (cockpit:app-action),
// so only scope:"main" registry ids may do anything. Quit and restart wait for the exit guard.

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createMainActions } from "../main-actions.mjs";
import { shortcutHelpText, withAppKeys } from "../public/lib/shortcuts.js";

/** @param {{ helpShortcuts?: () => Promise<import("../public/lib/shortcuts.js").Shortcut[]> }} [deps] */
function setup(deps = {}) {
  const dialog = { showMessageBox: mock.fn(async (/** @type {unknown[]} */ ..._args) => ({ response: 0 })) };
  const app = { quit: mock.fn(), relaunch: mock.fn() };
  const contents = {
    reload: mock.fn(),
    getZoomLevel: () => 0,
    setZoomLevel: mock.fn(),
    toggleDevTools: mock.fn(),
  };
  const win = { destroyed: false, isDestroyed: () => win.destroyed, webContents: contents, close: mock.fn() };
  /** @type {(() => void)[]} */
  const held = [];
  const actions = createMainActions({
    app: /** @type {never} */ (app),
    win: /** @type {never} */ (win),
    dialog: /** @type {never} */ (dialog),
    guarded: (proceed) => void held.push(proceed),
    ...deps,
  });
  return { actions, app, contents, win, held, dialog };
}

test("a main-scope registry id runs", () => {
  const { actions, contents, held } = setup();
  assert.equal(actions.run("devtools"), true);
  assert.equal(contents.toggleDevTools.mock.callCount(), 1);
  assert.equal(held.length, 0, "devtools is not a leaving action: nothing to ask");
});

test("reload waits for the exit guard: unsaved editor changes are asked about before the page reloads", () => {
  const { actions, contents, held } = setup();
  assert.equal(actions.run("reload"), true);
  assert.equal(contents.reload.mock.callCount(), 0, "not reloaded until the guard lets go");
  assert.equal(held.length, 1);
  held[0]?.();
  assert.equal(contents.reload.mock.callCount(), 1);
});

test("an app-scope id, an unknown id, a prototype name or a non-string does nothing", () => {
  const { actions, app, contents, win } = setup();
  for (const id of ["new-tab", "copy", "nope", "", "__proto__", "constructor", "toString", "hasOwnProperty"]) {
    assert.equal(actions.run(id), false, id);
  }
  for (const id of [undefined, null, 1, {}, [], ["quit"], { toString: () => "quit" }]) {
    assert.equal(actions.run(/** @type {never} */ (id)), false);
  }
  assert.equal(app.quit.mock.callCount() + contents.reload.mock.callCount() + win.close.mock.callCount(), 0);
});

test("nothing runs once the window is destroyed", () => {
  const { actions, win, contents } = setup();
  win.destroyed = true;
  assert.equal(actions.run("reload"), false);
  assert.equal(contents.reload.mock.callCount(), 0);
});

test("quit and restart wait for the exit guard; restart relaunches only when it lets go", () => {
  const { actions, app, held } = setup();
  assert.equal(actions.run("quit"), true);
  assert.equal(app.quit.mock.callCount(), 0, "held until the page agrees");
  held.shift()?.();
  assert.equal(app.quit.mock.callCount(), 1);

  assert.equal(actions.run("restart"), true);
  assert.equal(app.relaunch.mock.callCount(), 0, "a cancelled restart must not leave a relaunch scheduled");
  held.shift()?.();
  assert.equal(app.relaunch.mock.callCount(), 1);
  assert.equal(app.quit.mock.callCount(), 2);
});

test("restart uses the relaunch it is given (main.mjs carries the debug switch across it)", () => {
  const app = { quit: mock.fn(), relaunch: mock.fn() };
  const relaunch = mock.fn();
  const win = { isDestroyed: () => false, webContents: {} };
  const actions = createMainActions({
    app: /** @type {never} */ (app),
    win: /** @type {never} */ (win),
    dialog: /** @type {never} */ ({}),
    relaunch,
  });
  assert.equal(actions.run("restart"), true);
  assert.equal(relaunch.mock.callCount(), 1);
  assert.equal(app.relaunch.mock.callCount(), 0, "the given relaunch replaces app.relaunch");
  assert.equal(app.quit.mock.callCount(), 1);
});

const settled = () => new Promise((resolve) => setImmediate(resolve));

test("Help shows the shortcuts it is given when it opens, not the registry defaults", async () => {
  const keys = { linux: "Control+Alt+K", mac: "Control+Alt+K" };
  const { actions, win, dialog } = setup({ helpShortcuts: async () => withAppKeys({ "new-note": keys }) });
  assert.equal(actions.run("show-shortcuts"), true);
  await settled();
  assert.equal(dialog.showMessageBox.mock.callCount(), 1);
  const [parent, options] = /** @type {any[]} */ (dialog.showMessageBox.mock.calls.flatMap((call) => call.arguments));
  assert.equal(parent, win);
  assert.match(options.detail, /^New Scratch Note — Ctrl\+(Alt|Option)\+K$/m);
  assert.match(options.detail, /^Quit — (Ctrl|Cmd)\+Q$/m);
});

test("Help shows the registry's keys when no shortcuts are given", async () => {
  const { actions, dialog } = setup();
  actions.run("show-shortcuts");
  await settled();
  const [, options] = /** @type {any[]} */ (dialog.showMessageBox.mock.calls.flatMap((call) => call.arguments));
  assert.equal(options.detail, shortcutHelpText(process.platform));
});

test("Help does not open on a window that closed while the shortcuts were being read", async () => {
  const { actions, win, dialog } = setup();
  assert.equal(actions.run("show-shortcuts"), true);
  win.destroyed = true;
  await settled();
  assert.equal(dialog.showMessageBox.mock.callCount(), 0);
});
