// Main's side of recording a shortcut: whether the page is recording, forgotten when the page goes away, so
// that main's own shortcuts (Ctrl+Q above all) can never stay switched off.
import assert from "node:assert/strict";
import { test } from "node:test";
import { registerKeyCapture } from "../desktop-capture.mjs";

const ORIGIN = "http://127.0.0.1:1234";

function setup() {
  /** @type {boolean[]} */
  const menuIgnored = [];
  /** @type {Record<string, (...args: any[]) => void>} */
  const fired = {};
  const contents = {
    on: (/** @type {string} */ event, /** @type {(...args: any[]) => void} */ fn) => {
      fired[event] = fn;
    },
    setIgnoreMenuShortcuts: (/** @type {boolean} */ ignore) => void menuIgnored.push(ignore),
  };
  const win = {
    destroyed: false,
    isDestroyed: () => win.destroyed,
    /** Electron throws when a destroyed window's contents are read. */
    get webContents() {
      if (win.destroyed) throw new TypeError("Object has been destroyed");
      return contents;
    },
    on: (/** @type {string} */ event, /** @type {() => void} */ fn) => {
      fired[`win:${event}`] = fn;
    },
  };
  /** @type {(event: object, ...args: unknown[]) => void} */
  let receive = () => assert.fail("nothing registered");
  const ipcMain = {
    on: (/** @type {string} */ channel, /** @type {typeof receive} */ fn) => {
      assert.equal(channel, "cockpit:capture-active");
      receive = fn;
    },
  };
  const capture = registerKeyCapture({
    ipcMain: /** @type {any} */ (ipcMain),
    win: /** @type {any} */ (win),
    origin: ORIGIN,
  });
  const send = (/** @type {unknown[]} */ ...args) =>
    receive({ sender: contents, senderFrame: { url: `${ORIGIN}/` } }, ...args);
  return { capture, send, fired, win, contents, menuIgnored, receive: (/** @type {object} */ e) => receive(e, true) };
}

test("follows the page's boolean, and switches the menu's own shortcuts off with it", () => {
  const { capture, send, menuIgnored } = setup();
  assert.equal(capture.active, false);
  send(true);
  send(true);
  assert.equal(capture.active, true);
  send(false);
  send(false);
  assert.equal(capture.active, false);
  assert.deepEqual(menuIgnored, [true, false], "once per change");
});

test("anything but a boolean, another sender and another origin are ignored", () => {
  const { capture, send, receive, contents } = setup();
  for (const value of ["true", 1, null, undefined, {}]) send(value);
  receive({ sender: {}, senderFrame: { url: `${ORIGIN}/` } });
  receive({ sender: contents, senderFrame: { url: `${ORIGIN}5/` } });
  assert.equal(capture.active, false);
  send(true);
  send("false");
  assert.equal(capture.active, true, "nor does one of them end it");
});

test("ends when the page goes away or stops answering", () => {
  const { capture, send, fired, menuIgnored } = setup();
  const ends = {
    "a main-frame navigation to another document": () =>
      fired["did-start-navigation"]?.({ isMainFrame: true, isSameDocument: false }),
    "a renderer crash": () => fired["render-process-gone"]?.(),
    "a hung renderer": () => fired["win:unresponsive"]?.(),
  };
  for (const [name, end] of Object.entries(ends)) {
    send(true);
    assert.equal(capture.active, true);
    end();
    assert.equal(capture.active, false, name);
    assert.equal(menuIgnored.at(-1), false, name);
  }
});

test("closing the window ends it without touching the destroyed contents", () => {
  const { capture, send, fired, win } = setup();
  send(true);
  win.destroyed = true;
  fired["win:closed"]?.();
  assert.equal(capture.active, false);
});

test("a preview iframe loading, or a same-document navigation, does not end it", () => {
  const { capture, send, fired } = setup();
  send(true);
  fired["did-start-navigation"]?.({ isMainFrame: false, isSameDocument: false });
  fired["did-start-navigation"]?.({ isMainFrame: true, isSameDocument: true });
  assert.equal(capture.active, true);
});
