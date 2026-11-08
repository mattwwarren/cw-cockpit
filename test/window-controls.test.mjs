// registerWindowControls: the page is untrusted input, so only our own window's page may ask, and
// only for an action on the fixed list. Fake ipcMain and window; no Electron.

import assert from "node:assert/strict";
import { test } from "node:test";
import { registerWindowControls } from "../window-controls.mjs";

const ORIGIN = "http://127.0.0.1:4321";

/** @param {Record<string, (() => void)[]>} listeners @param {string} event @param {() => void} fn */
function listen(listeners, event, fn) {
  listeners[event] = [...(listeners[event] ?? []), fn];
}

/** A fake BrowserWindow that records what main did to it. */
function fakeWindow() {
  /** @type {string[]} */
  const calls = [];
  /** @type {Record<string, (() => void)[]>} */
  const winListeners = {};
  /** @type {Record<string, (() => void)[]>} */
  const contentsListeners = {};
  /** @type {unknown[]} */
  const sent = [];
  const win = {
    maximized: false,
    destroyed: false,
    minimize: () => calls.push("minimize"),
    maximize() {
      calls.push("maximize");
      win.maximized = true;
    },
    unmaximize() {
      calls.push("unmaximize");
      win.maximized = false;
    },
    close: () => calls.push("close"),
    isMaximized: () => win.maximized,
    isDestroyed: () => win.destroyed,
    on: (/** @type {string} */ event, /** @type {() => void} */ fn) => listen(winListeners, event, fn),
    webContents: {
      on: (/** @type {string} */ event, /** @type {() => void} */ fn) => listen(contentsListeners, event, fn),
      send: (/** @type {string} */ channel, /** @type {unknown} */ payload) => sent.push([channel, payload]),
    },
  };
  return { win, calls, winListeners, contentsListeners, sent };
}

/** Registers the controls against a fake ipcMain; returns what the page could call. */
function setup() {
  const fake = fakeWindow();
  /** @type {((event: {sender: unknown, senderFrame?: {url: string}}, action: unknown) => void)[]} */
  const handlers = [];
  /** @type {string[]} */
  const channels = [];
  const ipcMain = {
    on(
      /** @type {string} */ channel,
      /** @type {(event: {sender: unknown, senderFrame?: {url: string}}, action: unknown) => void} */ fn,
    ) {
      channels.push(channel);
      handlers.push(fn);
    },
  };
  registerWindowControls(/** @type {never} */ ({ ipcMain, win: fake.win, origin: ORIGIN }));
  assert.equal(handlers.length, 1);
  const ask = (
    /** @type {unknown} */ action,
    /** @type {unknown} */ sender = fake.win.webContents,
    /** @type {string} */ frameUrl = `${ORIGIN}/?t=token`,
  ) => handlers[0]?.({ sender, senderFrame: { url: frameUrl } }, action);
  return { ...fake, ask, channels };
}

test("the three listed actions act on the window from its own page", () => {
  const { ask, calls, channels } = setup();
  assert.deepEqual(channels, ["cockpit:window-action"]);
  ask("minimize");
  ask("close");
  assert.deepEqual(calls, ["minimize", "close"]);
});

test("toggle-maximize maximizes a normal window and restores a maximized one", () => {
  const { ask, calls, win } = setup();
  ask("toggle-maximize");
  assert.equal(win.maximized, true);
  ask("toggle-maximize");
  assert.equal(win.maximized, false);
  assert.deepEqual(calls, ["maximize", "unmaximize"]);
});

test("a message from any other sender is ignored", () => {
  const { ask, calls } = setup();
  ask("close", { not: "our window" });
  ask("minimize", null);
  assert.deepEqual(calls, []);
});

test("a message from a frame on another origin is ignored, even in our own window", () => {
  const { ask, calls } = setup();
  ask("close", undefined, "http://127.0.0.1:43210/"); // same host, port that merely starts with ours
  ask("close", undefined, "https://example.com/");
  ask("close", undefined, "not a url");
  assert.deepEqual(calls, []);
});

test("an unknown, non-string or prototype-named action does nothing", () => {
  const { ask, calls } = setup();
  for (const action of ["quit", "", "Close", "__proto__", "constructor", "toString", "hasOwnProperty"]) ask(action);
  for (const action of [undefined, null, 1, true, {}, [], ["close"], { toString: () => "close" }, Symbol("close")]) {
    ask(action);
  }
  assert.deepEqual(calls, []);
});

test("a destroyed window is never touched", () => {
  const { ask, calls, win } = setup();
  win.destroyed = true;
  ask("close");
  ask("toggle-maximize");
  assert.deepEqual(calls, []);
});

test("the window state is pushed on maximize, unmaximize and each page load, never once destroyed", () => {
  const { win, winListeners, contentsListeners, sent } = setup();
  win.maximized = true;
  winListeners.maximize?.forEach((fn) => void fn());
  win.maximized = false;
  winListeners.unmaximize?.forEach((fn) => void fn());
  contentsListeners["did-finish-load"]?.forEach((fn) => void fn());
  assert.deepEqual(sent, [
    ["cockpit:window-state", { maximized: true }],
    ["cockpit:window-state", { maximized: false }],
    ["cockpit:window-state", { maximized: false }],
  ]);
  win.destroyed = true;
  winListeners.maximize?.forEach((fn) => void fn());
  assert.equal(sent.length, 3);
});
