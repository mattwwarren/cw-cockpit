// Config editor: a check or a save that fails.
//
// Acceptance criteria:
//  - A save the server refuses (403, with a JSON reason or a plain-text body) or never receives says
//    "Not saved:" and why, in the footer and to screen readers. The editor never stays on "Saving…".
//  - The edited text stays in its field, the title still says "Unsaved changes" and the file on disk
//    is unchanged. An answer that cannot be read is not taken for a save. Saving again works once the cause is gone; Close still asks "Discard changes?".
//  - A check that cannot reach the server says so and keeps Save disabled; the next edit checks again.
//  - A save the server rejects because the config has problems puts the problem under its field.
//  - axe finds nothing in each error state.

import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import {
  button,
  configApi,
  dialog,
  field,
  launch,
  openEditor,
  option,
  reset,
  saved,
  saveEnabled,
  textOf,
} from "./config-editor-kit.mjs";
import { until } from "./flows.mjs";

/** @type {import("./flows.mjs").Cockpit} */
let c;
before(async () => {
  c = await launch();
});
after(async () => {
  await c?.close();
});
beforeEach(reset);

const validateApi = (/** @type {URL} */ url) => url.pathname === "/api/config/validate";
const footer = () => dialog().locator(".ce-status");
const announced = () => dialog().locator(".ce-foot [role=status]");

/** Answers every save (POST /api/config) with `respond`; reading the config still works. */
const failSaves = (/** @type {(route: import("playwright-core").Route) => Promise<void>} */ respond) =>
  c.page.route(configApi, (route) => (route.request().method() === "POST" ? respond(route) : route.continue()));

const reports = async (/** @type {string} */ message) => {
  let shown = "";
  await until(
    () => `the footer to say ${JSON.stringify(message)}, it says ${JSON.stringify(shown)}`,
    async () => {
      shown = await textOf(footer());
      return shown === message;
    },
  );
  assert.equal(await textOf(announced()), message, "screen readers are told the same");
};

/** What every failed save leaves behind. `onDisk` is the file before the save. */
async function assertNotSaved(
  /** @type {{ message: string, label: string, text: string, onDisk: unknown }} */ { message, label, text, onDisk },
) {
  await reports(message);
  await saveEnabled(); // the failure stays on screen through the check that follows it
  await reports(message);
  assert.equal(await dialog().locator(".ce-status[data-validity='saving']").count(), 0);
  assert.equal(await field(label).inputValue(), text, "the edited text is kept");
  assert.equal(await dialog().locator(".ce-dirty").isVisible(), true);
  assert.deepEqual(saved(), onDisk, "the file is unchanged");
}

/** Close asks before losing the edit; Keep editing returns to it. */
async function assertCloseAsks() {
  await button("Close").click();
  const ask = c.page.getByRole("dialog", { name: "Discard changes?" });
  await ask.waitFor();
  await ask.getByRole("button", { name: "Keep editing", exact: true }).click();
  await ask.waitFor({ state: "hidden" });
  assert.equal(await dialog().isVisible(), true);
}

async function renameAndSave(/** @type {string} */ name) {
  await openEditor();
  await field("Name").fill(name);
  await until("Save to enable", saveEnabled);
  const onDisk = saved();
  await button("Save").click();
  return onDisk;
}

const scan = () => assertAccessible(c.page, "config-editor", { within: "dialog[open]" });

test("a refused save (403) shows the server's reason, keeps the text and can be retried", async () => {
  await failSaves((route) => route.fulfill({ status: 403, json: { error: "bad origin" } }));
  try {
    const onDisk = await renameAndSave("Refused");
    await assertNotSaved({ message: "Not saved: bad origin", label: "Name", text: "Refused", onDisk });
    assert.equal(await button("Save").isEnabled(), true);
    await c.shot("save-refused");
    await scan();
  } finally {
    await c.page.unroute(configApi);
  }
  await button("Save").click();
  await until("the retry to land", () => saved().launchers[0].label === "Refused");
});

test("a refused save (403) with a plain-text body shows the HTTP status", async () => {
  await failSaves((route) => route.fulfill({ status: 403, contentType: "text/plain", body: "forbidden" }));
  try {
    const onDisk = await renameAndSave("Forbidden");
    await assertNotSaved({ message: "Not saved: HTTP 403", label: "Name", text: "Forbidden", onDisk });
    assert.equal(await button("Save").isEnabled(), true);
    await c.shot("save-forbidden");
    await scan();
  } finally {
    await c.page.unroute(configApi);
  }
  await assertCloseAsks();
});

test("an unreadable answer to a save is a failure, even with a 200", async () => {
  await failSaves((route) => route.fulfill({ status: 200, contentType: "text/plain", body: "proxy page" }));
  try {
    await renameAndSave("Unread");
    await until("the save to be reported as failed", async () => /^Not saved: ./.test(await textOf(footer())));
    assert.equal(await dialog().locator(".ce-dirty").isVisible(), true, "not taken for saved");
  } finally {
    await c.page.unroute(configApi);
  }
});

test("a save that never reaches the server says so and can be retried", async () => {
  await failSaves((route) => route.abort());
  try {
    const onDisk = await renameAndSave("Offline");
    await assertNotSaved({ message: "Not saved: Failed to fetch", label: "Name", text: "Offline", onDisk });
    await c.shot("save-network-error");
    await scan();
  } finally {
    await c.page.unroute(configApi);
  }
  await button("Save").click();
  await until("the retry to land", () => saved().launchers[0].label === "Offline");
});

test("a check that cannot reach the server says so, and the next edit checks again", async () => {
  await openEditor();
  const onDisk = saved();
  await c.page.route(validateApi, (route) => route.abort());
  try {
    await field("Name").fill("Unchecked");
    await reports("Could not check the configuration: Failed to fetch");
    assert.equal(await button("Save").isDisabled(), true);
    assert.equal(await field("Name").inputValue(), "Unchecked");
    assert.equal(await dialog().locator(".ce-dirty").isVisible(), true);
    assert.deepEqual(saved(), onDisk);
    await c.shot("check-network-error");
    await scan();
  } finally {
    await c.page.unroute(validateApi);
  }
  await field("Name").fill("Checked");
  await until("Save to enable", saveEnabled);
  await reports("Ready to save");
});

test("a save the server finds problems in says nothing was saved and marks the field", async () => {
  const gone = join(c.root, "gone");
  mkdirSync(gone);
  await openEditor();
  await option("General").click();
  await field("Workspace root").fill(gone);
  await until("Save to enable", saveEnabled);
  const onDisk = saved();
  rmSync(gone, { recursive: true }); // it passed the check, and is gone when the save arrives
  await button("Save").click();
  await assertNotSaved({
    message: "Not saved: config has problems; nothing was saved",
    label: "Workspace root",
    text: gone,
    onDisk,
  });
  await dialog().locator(".ce-error", { hasText: "does not exist" }).waitFor();
  assert.equal(await field("Workspace root").getAttribute("aria-invalid"), "true");
  await c.shot("save-problems");
  await scan();
  await assertCloseAsks();
  await field("Workspace root").fill(c.root);
  await until("the error to clear", async () => (await dialog().locator(".ce-error").count()) === 0);
});
