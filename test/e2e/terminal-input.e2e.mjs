// Keystrokes typed into a terminal whose WebSocket is still connecting are not lost.
//
// Acceptance criteria:
//  - Text typed right after a tab opens, while its socket is still CONNECTING, reaches the shell,
//    in order, once the socket opens (nothing is sent early: the stand-in socket throws on that).
//  - If the connection closes before it ever opened, the pane shows its "connection closed"
//    banner (no silent loss) and the text typed meanwhile is NOT replayed into the session when
//    the operator reattaches.
//  - Input that overflowed the buffer is dropped whole: later (small) keystrokes are not replayed
//    after the hole, and the banner keeps saying input was lost.
//  - A replacement socket does not inherit what was typed for the socket it replaced.
//
// The page's WebSocket is replaced by a stand-in whose real socket is created (or fails) after a
// delay, so "typed while connecting" is a fact of the test and not a race.

import assert from "node:assert/strict";
import { test } from "node:test";
import { sleep, until } from "./flows.mjs";
import { focusTerminal, launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const CONNECT_DELAY_MS = 1500;
const FLUSH_GRACE_MS = 500;

/** Replaces the page's WebSocket: "slow" opens the real socket after a delay, "fail" closes without opening. */
function standInSocket(/** @type {Cockpit} */ c, /** @type {"slow" | "fail"} */ mode) {
  return c.page.evaluate(
    ([how, delay]) => {
      const w = /** @type {any} */ (window);
      w.__RealWebSocket ??= w.WebSocket;
      const Real = w.__RealWebSocket;
      w.__standIn = { states: [], sockets: [], inputs: [] };
      w.WebSocket = class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        constructor(/** @type {string} */ url) {
          this.binaryType = "blob";
          this.real = null;
          this.failed = false;
          this.cancelled = false;
          w.__standIn.sockets.push(this);
          /** @type {[string, (e: Event) => void][]} */
          this.listeners = [];
          setTimeout(() => {
            if (this.cancelled) return;
            if (how === "fail") {
              this.failed = true;
              for (const [type, fn] of this.listeners) if (type === "close") fn(new Event("close"));
              return;
            }
            this.real = new Real(url);
            this.real.binaryType = this.binaryType;
            for (const [type, fn] of this.listeners) this.real.addEventListener(type, fn);
          }, delay);
        }
        get readyState() {
          return this.failed ? 3 : this.real ? this.real.readyState : 0;
        }
        addEventListener(/** @type {string} */ type, /** @type {(e: Event) => void} */ fn) {
          this.listeners.push([type, fn]);
          this.real?.addEventListener(type, fn);
        }
        send(/** @type {string} */ data) {
          if (!this.real) throw new Error("send before the socket opened");
          w.__standIn.states.push(this.real.readyState);
          const msg = JSON.parse(data);
          if (msg.type === "input") w.__standIn.inputs.push(msg.data);
          this.real.send(data);
        }
        close() {
          this.cancelled = true;
          this.real?.close();
        }
      };
    },
    /** @type {const} */ ([mode, CONNECT_DELAY_MS]),
  );
}
const restoreSocket = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.WebSocket = w.__RealWebSocket;
  });

/** Opens a tab for `dir` and waits only for its terminal element: no prompt wait, on purpose. */
async function openTabQuickly(/** @type {Cockpit} */ c, /** @type {string} */ dir) {
  const row = c.page.locator("#treelist .noderow").filter({ has: c.page.locator(".nname", { hasText: dir }) });
  await row.locator(".node").dblclick();
  await c.page.locator(".tabview.active .pane.focused .xterm").first().waitFor();
}

test("text typed while the socket is connecting reaches the shell, in order", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await standInSocket(c, "slow");
    await openTabQuickly(c, "alpha");
    await c.page.keyboard.type("echo buffered-$((6 * 7))");
    await c.page.keyboard.press("Enter");
    const stillConnecting = await c.page.evaluate(() => {
      const row = document.querySelector(".tabview.active .pane.focused");
      return row?.querySelector(".banner")?.classList.contains("show") === false;
    });
    assert.ok(stillConnecting);
    assert.equal(
      await c.page.evaluate(() => /** @type {any} */ (window).__standIn.states.length),
      0,
      "nothing was sent before the socket opened",
    );
    await c.waitForTerminal(/^buffered-42$/m, 15_000);
    const states = await c.page.evaluate(() => /** @type {any} */ (window).__standIn.states);
    assert.ok(
      states.length > 0 && states.every((/** @type {number} */ s) => s === 1),
      "it all went out on an open socket",
    );
    await c.shot("typed-while-connecting");
  } finally {
    await c.close();
  }
});

test("a connection that closes before it opened shows the banner and does not replay what was typed", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await standInSocket(c, "fail");
    await openTabQuickly(c, "alpha");
    await c.page.keyboard.type("echo dropped-$((1 + 1))");
    await c.page.keyboard.press("Enter");
    const banner = c.page.locator(".tabview.active .pane.focused .banner");
    await banner.waitFor({ state: "visible" });
    assert.match((await banner.textContent()) ?? "", /connection closed/);
    await c.shot("connection-failed-banner");
    // Reattach with a working socket: the session works, and the earlier text never arrives.
    await restoreSocket(c);
    await banner.click();
    await until("the banner to clear", async () => !(await banner.isVisible()));
    await until("the shell's prompt", async () =>
      c.page.evaluate(
        () => (document.querySelector(".tabview.active .pane.focused .xterm-rows")?.textContent ?? "").trim() !== "",
      ),
    );
    await focusTerminal(c.page); // the banner click moved focus to the banner
    await c.page.keyboard.type("echo after-$((6 * 7))");
    await c.page.keyboard.press("Enter");
    const screen = await c.waitForTerminal(/^after-42$/m);
    assert.doesNotMatch(screen, /^dropped-2$/m, "input typed for the failed connection was replayed");
  } finally {
    await c.close();
  }
});

/** Input messages that reached the real socket (resize messages are not input; terminal replies are). */
const sentInput = (/** @type {Cockpit} */ c) => c.page.evaluate(() => /** @type {any} */ (window).__standIn.inputs);
const OVERFLOW_CHARS = 70_000; // past the 64 KB buffer limit in one paste

test("input that overflowed the buffer is dropped whole, not replayed with a hole in it", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await standInSocket(c, "slow");
    await openTabQuickly(c, "alpha");
    await c.page.keyboard.type("echo before-hole");
    await c.page.keyboard.insertText("x".repeat(OVERFLOW_CHARS));
    const banner = c.page.locator(".tabview.active .pane.focused .banner");
    await banner.waitFor({ state: "visible" });
    assert.match((await banner.textContent()) ?? "", /some input was not sent/);
    await c.page.keyboard.type("echo after-hole");
    await c.page.keyboard.press("Enter");
    await until("the real socket to open", () =>
      c.page.evaluate(() => /** @type {any} */ (window).__standIn.sockets[0].real?.readyState === 1),
    );
    await sleep(FLUSH_GRACE_MS); // negative assertion: the open handler would flush within a tick
    // The terminal itself answers the shell's queries once open; only what was typed is in question.
    assert.doesNotMatch((await sentInput(c)).join(""), /hole|x{10}/, "a gapped stream was replayed into the session");
    assert.ok(await banner.isVisible(), "the banner that reports lost input stays up");
  } finally {
    await c.close();
  }
});

test("a replacement socket does not inherit input typed for the socket it replaced", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await standInSocket(c, "slow");
    await openTabQuickly(c, "alpha");
    await c.page.keyboard.type("echo stale-$((1 + 1))");
    await c.page.keyboard.press("Enter");
    await c.page.keyboard.insertText("x".repeat(OVERFLOW_CHARS)); // raises the banner while still connecting
    const banner = c.page.locator(".tabview.active .pane.focused .banner");
    await banner.waitFor({ state: "visible" });
    await banner.click(); // reattach: replaces the socket that never opened
    await until("the replacement socket to open and the prompt to show", async () =>
      c.page.evaluate(
        () => (document.querySelector(".tabview.active .pane.focused .xterm-rows")?.textContent ?? "").trim() !== "",
      ),
    );
    await focusTerminal(c.page);
    await c.page.keyboard.type("echo fresh-$((6 * 7))");
    await c.page.keyboard.press("Enter");
    const screen = await c.waitForTerminal(/^fresh-42$/m, 15_000);
    assert.doesNotMatch(screen, /^stale-2$/m, "input typed for the replaced socket was replayed");
  } finally {
    await c.close();
  }
});
