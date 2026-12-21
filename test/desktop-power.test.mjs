// Main's side of keep-awake: one power-save blocker, held only as the page asks and released when the
// page goes away.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createKeepAwake, registerDesktopPower } from "../desktop-power.mjs";

const blocker = () => {
  /** @type {string[]} */
  const log = [];
  let next = 7;
  return {
    log,
    start: (/** @type {string} */ type) => {
      log.push(`start ${type}`);
      return next++;
    },
    stop: (/** @type {number} */ id) => void log.push(`stop ${id}`),
  };
};

test("holds one blocker however often the page says true, and stops the one it started", () => {
  const b = blocker();
  const keepAwake = createKeepAwake({ powerSaveBlocker: b });
  keepAwake.set(false);
  keepAwake.set(true);
  keepAwake.set(true);
  assert.equal(keepAwake.held, true);
  keepAwake.set(false);
  keepAwake.set(false);
  assert.equal(keepAwake.held, false);
  assert.deepEqual(b.log, ["start prevent-display-sleep", "stop 7"]);
});

test("only the page's own boolean counts; a main-frame navigation, a crash or closing the window releases the hold", () => {
  const b = blocker();
  /** @type {((...args: unknown[]) => void) | undefined} */
  let handler;
  /** @type {Record<string, (...args: any[]) => void>} */
  const fired = {};
  const origin = "http://127.0.0.1:1234";
  const win = {
    isDestroyed: () => false,
    webContents: {
      on: (/** @type {string} */ event, /** @type {(...args: any[]) => void} */ fn) => {
        fired[event] = fn;
      },
    },
    on: (/** @type {string} */ event, /** @type {() => void} */ fn) => {
      fired[`win:${event}`] = fn;
    },
  };
  const ipcMain = {
    on: (/** @type {string} */ channel, /** @type {(event: object, ...args: unknown[]) => void} */ fn) => {
      assert.equal(channel, "cockpit:keep-awake");
      handler = (...args) => fn({ sender: win.webContents, senderFrame: { url: `${origin}/` } }, ...args);
    },
  };
  const keepAwake = registerDesktopPower({
    ipcMain: /** @type {any} */ (ipcMain),
    win: /** @type {any} */ (win),
    origin,
    powerSaveBlocker: b,
  });
  handler?.("yes");
  handler?.(1);
  assert.equal(keepAwake.held, false, "not a boolean: ignored");
  const releases = {
    "a main-frame navigation to another document": () =>
      fired["did-start-navigation"]?.({ isMainFrame: true, isSameDocument: false }),
    "a renderer crash": () => fired["render-process-gone"]?.(),
    "closing the window": () => fired["win:closed"]?.(),
  };
  for (const [name, release] of Object.entries(releases)) {
    handler?.(true);
    assert.equal(keepAwake.held, true);
    release();
    assert.equal(keepAwake.held, false, name);
  }
});

test("a preview iframe loading, or a same-document navigation, does not drop the hold", () => {
  const b = blocker();
  /** @type {((...args: unknown[]) => void) | undefined} */
  let handler;
  /** @type {Record<string, (...args: any[]) => void>} */
  const fired = {};
  const origin = "http://127.0.0.1:1234";
  const win = {
    isDestroyed: () => false,
    webContents: {
      on: (/** @type {string} */ event, /** @type {(...args: any[]) => void} */ fn) => {
        fired[event] = fn;
      },
    },
    on: () => {},
  };
  const ipcMain = {
    on: (/** @type {string} */ _channel, /** @type {(event: object, ...args: unknown[]) => void} */ fn) => {
      handler = (...args) => fn({ sender: win.webContents, senderFrame: { url: `${origin}/` } }, ...args);
    },
  };
  const keepAwake = registerDesktopPower({
    ipcMain: /** @type {any} */ (ipcMain),
    win: /** @type {any} */ (win),
    origin,
    powerSaveBlocker: b,
  });
  handler?.(true);
  fired["did-start-navigation"]?.({ isMainFrame: false, isSameDocument: false }); // the preview pane's iframe
  fired["did-start-navigation"]?.({ isMainFrame: true, isSameDocument: true }); // location.hash, pushState
  assert.equal(keepAwake.held, true);
  assert.deepEqual(b.log, ["start prevent-display-sleep"]);
});
