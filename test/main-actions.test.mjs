// main-actions.mjs run(): the page can ask main to run a registry action by id (cockpit:app-action),
// so only scope:"main" registry ids may do anything. Quit and restart wait for the exit guard.

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createMainActions } from "../main-actions.mjs";
import { resolveKeybindings } from "../public/lib/keybindings.js";
import { shortcutHelpText, withAppKeys } from "../public/lib/shortcuts.js";

/** @typedef {import("../public/lib/shortcuts.js").Shortcut} Shortcut */

/** @param {{ shortcuts?: Shortcut[], helpShortcuts?: () => Promise<Shortcut[]>, capturing?: () => boolean }} [deps] */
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

/** The shortcuts of a config whose `keybindings` give each id this key on every platform (null: none). */
const startedWith = (/** @type {Record<string, string | null>} */ keys) =>
  resolveKeybindings(Object.fromEntries(Object.entries(keys).map(([id, key]) => [id, key && { linux: key, mac: key }])))
    .shortcuts;

/** Presses a chord on before-input-event; returns whether main consumed it. */
function press(/** @type {ReturnType<typeof setup>["actions"]} */ actions, /** @type {string} */ chord) {
  const parts = chord.split("+");
  const event = { preventDefault: mock.fn() };
  const input = {
    type: "keyDown",
    key: parts.pop(),
    code: "",
    control: parts.includes("Control"),
    meta: parts.includes("Command"),
    alt: parts.includes("Alt"),
    shift: parts.includes("Shift"),
    isAutoRepeat: false,
  };
  actions.handleInput(/** @type {never} */ (event), /** @type {never} */ (input));
  return event.preventDefault.mock.callCount() === 1;
}
const MOD = process.platform === "darwin" ? "Command" : "Control";

test("a rebound main shortcut runs on its new key; the default key is left to the page", () => {
  const { actions, held } = setup({ shortcuts: startedWith({ quit: "Control+Alt+J" }) });
  assert.equal(press(actions, `${MOD}+q`), false);
  assert.equal(held.length, 0);
  assert.equal(press(actions, "Control+Alt+j"), true);
  assert.equal(held.length, 1, "quit asked the exit guard");
});

test("a rebound zoom-in loses its alternates too", () => {
  const { actions, contents } = setup({ shortcuts: startedWith({ "zoom-in": "Control+Alt+K" }) });
  for (const chord of [`${MOD}+=`, `${MOD}+Shift+=`]) assert.equal(press(actions, chord), false, chord);
  assert.equal(press(actions, "Control+Alt+k"), true);
  assert.equal(contents.setZoomLevel.mock.callCount(), 1);
});

test("an unbound main shortcut leaves its key to the page and still runs from the menu", () => {
  const { actions, held } = setup({ shortcuts: startedWith({ quit: null }) });
  assert.equal(press(actions, `${MOD}+q`), false);
  assert.equal(actions.run("quit"), true);
  assert.equal(held.length, 1);
});

test("without shortcuts main runs the registry's keys", () => {
  const { actions, held } = setup();
  assert.equal(press(actions, `${MOD}+q`), true);
  assert.equal(held.length, 1);
});

test("Help shows the shortcuts main started with when nothing reads newer ones", async () => {
  const shortcuts = startedWith({ quit: "Control+Alt+J" });
  const { actions, dialog } = setup({ shortcuts });
  actions.run("show-shortcuts");
  await settled();
  const [, options] = /** @type {any[]} */ (dialog.showMessageBox.mock.calls.flatMap((call) => call.arguments));
  assert.equal(options.detail, shortcutHelpText(process.platform, shortcuts));
});

test("while the page records a shortcut every key is the page's; a menu click still runs", () => {
  let capturing = true;
  const { actions, contents, held } = setup({ capturing: () => capturing });
  assert.equal(press(actions, `${MOD}+q`), false, "not consumed");
  assert.equal(held.length, 0, "and quit did not run");
  assert.equal(actions.run("devtools"), true);
  assert.equal(contents.toggleDevTools.mock.callCount(), 1);
  capturing = false;
  assert.equal(press(actions, `${MOD}+q`), true);
  assert.equal(held.length, 1);
});
