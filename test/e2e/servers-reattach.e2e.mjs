// Running servers come back after a restart, and a running server is never started twice
// (UX-CONVENTIONS.md "Servers drawer").
//
// Acceptance criteria:
//  - After the app restarts, every server command that is still running has its view in the Servers
//    drawer again, even when its view was never saved (lost storage, or a view closed before the
//    restart). A server that exited comes back only when its view was saved, and a saved view whose
//    session is gone stays saved.
//    (The restart is a page reload: the page's state is rebuilt and the tmux server keeps running,
//    which is what an app restart does to servers. The server process holds no per-session state.)
//  - Choosing a running server in Start server shows the running session instead of starting a
//    second copy (servers such as `cw dev-queue serve` hold a lock, so a copy would die at once).
//    The picker says which servers are running, and the drawer says it showed the running one.

import assert from "node:assert/strict";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const SERVERS = [{ id: "one", label: "Server one", path: "", command: ["sh"] }];

/** Names of the server sessions the cockpit's tmux holds, live or exited. */
const serverSessions = (/** @type {Cockpit} */ c, /** @type {boolean} */ exited) =>
  c.page.evaluate(async (wantExited) => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
    const { getJson } = await import(new URL("core/api.js", base).href);
    const { terminals } = await getJson("/api/terminals");
    return terminals
      .filter((/** @type {any} */ t) => t.purpose === "server" && t.exited === wantExited)
      .map((/** @type {any} */ t) => t.name);
  }, exited);
const runningServers = (/** @type {Cockpit} */ c) => serverSessions(c, false);

const serverTabs = (/** @type {Cockpit} */ c) => c.page.locator('#servertabs [role="tab"]');

test("running servers reattach after a restart, and starting a running server shows it", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"], servers: SERVERS });
  try {
    await c.page.locator("#servers summary").click();
    await c.page.locator("#servernew").selectOption("one");
    await serverTabs(c).first().waitFor();
    const [name] = await runningServers(c);
    assert.ok(name, "the server is running");

    // A restart that lost the saved views: the running server still comes back.
    await c.page.evaluate(() => {
      localStorage.removeItem("cockpit.servers");
      localStorage.removeItem("cockpit.servers.active");
    });
    await c.page.reload();
    await until("the running server's view to come back", async () => (await serverTabs(c).count()) === 1);
    assert.match((await serverTabs(c).first().textContent()) ?? "", /Server one/);
    await c.shot("reattached-after-restart");

    // Close the view (the command keeps running): the picker says it is running...
    await c.page.getByRole("button", { name: "Close server view Server one" }).click();
    await until("the view to close", async () => (await serverTabs(c).count()) === 0);
    const option = c.page.locator('#servernew option[value="one"]');
    await until("the picker to mark the server as running", async () =>
      /running: show it/.test((await option.textContent()) ?? ""),
    );
    assert.equal(await option.isDisabled(), false, "a running server stays choosable");
    await c.shot("picker-running");
    await assertAccessible(c.page, "servers-running-picker", { within: "#servers" });

    // ...and choosing it shows that session again instead of starting a second copy.
    await c.page.locator("#servernew").selectOption("one");
    await until("the running server to be shown again", async () => (await serverTabs(c).count()) === 1);
    assert.deepEqual(await runningServers(c), [name], "no second copy was started");
    assert.match(
      (await c.page.locator("#servermessage").textContent()) ?? "",
      /already running; showing it/,
      "the drawer says it showed the running server",
    );
    await c.shot("shown-not-restarted");
  } finally {
    await c.close();
  }
});

/** Waits until the (reloaded) page has handled a successful terminal poll, which is when it restores server views. */
const terminalsPolled = (/** @type {Cockpit} */ c) =>
  until("the page's first terminal poll", () =>
    c.page.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { state } = await import(new URL("core/state.js", base).href);
      return state.terminalsOk === true;
    }),
  );

const tabLabels = async (/** @type {Cockpit} */ c) => (await serverTabs(c).allTextContents()).sort();

test("an exited server comes back after a restart only when its view was saved", async () => {
  // "brief" exits after 2 s the first time it runs and stays up every time after (a flag file in
  // its directory), so one command can have an exited copy beside a running one.
  const servers = [
    { id: "one", label: "Server one", path: "", command: ["sh"] },
    {
      id: "brief",
      label: "Brief server",
      path: "",
      command: ["sh", "-c", "if [ -e brief.flag ]; then sleep 600; else touch brief.flag; sleep 2; fi"],
    },
  ];
  const c = await launchCockpit({ workspaceDirs: ["alpha"], servers });
  try {
    await c.page.locator("#servers summary").click();
    for (const id of ["one", "brief"]) {
      const before = await serverTabs(c).count();
      await c.page.locator("#servernew").selectOption(id);
      await until(`the ${id} view`, async () => (await serverTabs(c).count()) === before + 1);
    }
    await until("the brief server to exit", async () => (await serverSessions(c, true)).length === 1, 10_000);
    const [dead] = await serverSessions(c, true);

    // Saved views: the exited server's view comes back with its output, beside the running one.
    await c.page.reload();
    await until("both saved views to come back", async () => (await serverTabs(c).count()) === 2);
    assert.match((await tabLabels(c)).join(" | "), /Brief server.*Exited/);
    await c.shot("exited-saved-restored");

    // An exited copy does not count as running, so Start server starts a new copy beside it...
    await c.page.locator("#servernew").selectOption("brief");
    await until("a second brief copy", async () => (await serverTabs(c).count()) === 3);
    await until("the second copy to be running", async () => (await runningServers(c)).length === 2);
    // ...and relaunching the exited copy now is refused, with a banner that says what to do instead.
    await c.page.getByRole("tab", { name: /Brief server.*Exited/ }).click();
    const banner = c.page.locator(`#server-view-${dead} .banner`);
    await banner.click();
    await until("the relaunch to be refused", async () =>
      /already running in another session/.test((await banner.textContent()) ?? ""),
    );
    const refusal = (await banner.textContent()) ?? "";
    assert.match(refusal, /^Relaunch failed: Brief server is already running in another session\. Close this view/);
    assert.doesNotMatch(refusal, /try again/, "retrying cannot help, so the banner does not offer it");
    assert.equal((await runningServers(c)).length, 2, "the refused relaunch started nothing");
    await c.shot("relaunch-refused");

    // No saved views: only the running servers come back; the dead session does not pile up.
    await c.page.evaluate(() => {
      localStorage.removeItem("cockpit.servers");
      localStorage.removeItem("cockpit.servers.active");
    });
    await c.page.reload();
    await terminalsPolled(c);
    const labels = await tabLabels(c);
    assert.equal(labels.length, 2, `only the running servers are shown, got ${labels.join(" | ")}`);
    assert.doesNotMatch(labels.join(" | "), /Exited/);

    // Saved views whose sessions are gone (tmux emptied, terminals off) stay saved for a later
    // launch: a restore that attached nothing writes nothing.
    const live = await runningServers(c);
    await c.page.evaluate(async (names) => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { postJson } = await import(new URL("core/api.js", base).href);
      for (const name of names) await postJson("/api/terminals/kill", { name });
    }, live);
    await until("the server sessions to be gone", async () => (await runningServers(c)).length === 0);
    await c.page.reload();
    await terminalsPolled(c);
    assert.equal(await serverTabs(c).count(), 0, "a gone session gets no view");
    const saved = (await c.page.evaluate(() => localStorage.getItem("cockpit.servers"))) ?? "";
    for (const name of live) assert.match(saved, new RegExp(name), `the saved view of ${name} is kept`);
  } finally {
    await c.close();
  }
});
