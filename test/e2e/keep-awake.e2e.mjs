// Keeping the computer awake (config.json `power.keepAwake`), against the real Electron app. The test
// watches the main process's power-save blocker through Playwright's main-process hook; nothing here
// can tell whether the operating system then stays awake, only that the app asks for it and lets go.
//
// Acceptance criteria:
//  - "always" holds one blocker once the page has the setting, and a preview-style iframe loading
//    does not drop it; "off" after a reload releases it.
//  - "while-working" holds while an agent is working and lets go when none is, without a reload.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

/** Records every start and stop of the main process's power-save blocker. */
async function watchBlocker(/** @type {Cockpit} */ c) {
  await c.app.evaluate(({ powerSaveBlocker }) => {
    /** @type {string[]} */
    const log = [];
    Reflect.set(globalThis, "keepAwakeLog", log);
    const start = powerSaveBlocker.start.bind(powerSaveBlocker);
    const stop = powerSaveBlocker.stop.bind(powerSaveBlocker);
    powerSaveBlocker.start = (type) => {
      log.push(`start ${type}`);
      return start(type);
    };
    powerSaveBlocker.stop = (id) => {
      log.push("stop");
      return stop(id);
    };
  });
}

const events = (/** @type {Cockpit} */ c) => c.app.evaluate(() => Reflect.get(globalThis, "keepAwakeLog") ?? []);

/** Saves `power.keepAwake` in the launcher config and reloads the page, which reads it again. */
async function setMode(/** @type {Cockpit} */ c, /** @type {string} */ mode) {
  const config = JSON.parse(readFileSync(c.configPath, "utf8"));
  writeFileSync(c.configPath, JSON.stringify({ ...config, power: { keepAwake: mode } }, null, 2));
  await c.page.reload();
}

const agents = (/** @type {string} */ state) => [
  { id: "agent-1", sessionId: "s-1", state, cwd: "/tmp/keep-awake", name: "worker", pid: 4242 },
];

test("always holds one blocker, a preview-style iframe does not drop it, and off releases it", async () => {
  const c = await launchCockpit();
  try {
    await watchBlocker(c);
    await setMode(c, "always");
    await until("the blocker to start", async () => (await events(c)).includes("start prevent-display-sleep"));
    await c.page.evaluate(
      () =>
        new Promise((resolve) => {
          const frame = document.createElement("iframe");
          frame.addEventListener("load", () => resolve(undefined), { once: true });
          frame.srcdoc = "<p>a preview</p>";
          document.body.append(frame);
        }),
    );
    await c.page.waitForTimeout(500);
    assert.deepEqual(await events(c), ["start prevent-display-sleep"], "an iframe load must not release the hold");

    await setMode(c, "off");
    await until("the blocker to stop", async () => (await events(c)).at(-1) === "stop");
    assert.deepEqual(await events(c), ["start prevent-display-sleep", "stop"]);
  } finally {
    await c.close();
  }
});

test("while-working holds while an agent works and lets go when none does", async () => {
  const c = await launchCockpit();
  try {
    await watchBlocker(c);
    await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agents("working") }));
    await setMode(c, "while-working");
    await until("the blocker to start", async () => (await events(c)).includes("start prevent-display-sleep"), 20_000);

    await c.page.unroute("**/api/agents*");
    await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agents("done") }));
    await until("the blocker to stop", async () => (await events(c)).at(-1) === "stop", 20_000);
    assert.equal((await events(c)).filter((e) => e.startsWith("start")).length, 1, "held once, not re-started");
  } finally {
    await c.close();
  }
});
