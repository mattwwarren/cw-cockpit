// Squad board list acceptance flow.
// - A provisional feed restart updates ticket facts but preserves the last usable Status gate as stale.
// - A fresh Status observation can clear that gate without changing ticket identity.
// - Authoritative selected-ticket loss announces once and moves focus to the heading.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { board, cwResponse, ticket } from "../board-fixtures.mjs";
import { assertAccessible } from "./axe.mjs";
import { exerciseBoardScrollPreservation } from "./board-kit.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

let c;
beforeEach(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"] });
});
afterEach(async () => {
  await c?.close();
});

test("Status gates survive a restart, then selected authoritative loss is announced once", async () => {
  let response = cwResponse(board({ tickets: [ticket({ ticketId: "64", client: "alpha" })] }));
  const initial = response.board.clients[0];
  Object.assign(initial, {
    attention: "blocked",
    laneCap: true,
    tag: "maintenance",
    detail: ["operator hold"],
  });
  let cwRequests = 0;
  await c.page.route("**/api/cw*", (route) => {
    cwRequests += 1;
    return route.fulfill({ json: response });
  });
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  const pane = c.page.locator(".squad-board");
  const row = pane.getByRole("button", { name: /alpha.*Ticket 64/ });
  await row.waitFor();
  await row.click();
  await until(
    "initial Status gate disclosure",
    async () => (await pane.getByText("operator hold", { exact: true }).count()) === 1,
  );

  const restartedTicket = ticket({ ticketId: "64", client: "alpha", status: "reviewing", stage: "review" });
  const restarted = board({ instanceId: "instance-b", sequence: 0, tickets: [restartedTicket], freshness: "empty" });
  restarted.roster = { state: "provisional", publishedAt: null, stale: true };
  for (const name of ["tasks", "peek"])
    Object.assign(restarted.sources[name], { ok: false, settledAt: null, dataAt: null, stale: true });
  Object.assign(restarted.sources.status, {
    ok: false,
    stale: true,
    error: "Status temporarily unavailable",
    settledAt: null,
    dataAt: null,
  });
  response = cwResponse(restarted);
  await until("restarted ticket facts with remembered stale gate", async () => {
    const text = (await pane.locator(".board-details").textContent()) ?? "";
    return text.includes("reviewing · Stale") && text.includes("blocked · Stale") && text.includes("operator hold");
  });
  await assertAccessible(c.page, "board-restarted-stale-gate");
  await c.shot("board-restarted-stale-gate");

  const fresh = board({ instanceId: "instance-b", sequence: 1, tickets: [restartedTicket] });
  response = cwResponse(fresh);
  await until("fresh Status clears the remembered gate", async () => {
    const text = (await pane.locator(".board-details").textContent()) ?? "";
    return text.includes("Attention") && text.includes("fine") && !text.includes("operator hold");
  });
  await assertAccessible(c.page, "board-fresh-status-cleared");
  await c.shot("board-fresh-status-cleared");

  const selectedKey = await c.page.evaluate(async () => {
    const base = new URL(/** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src);
    const { state } = await import(new URL("core/state.js", base).href);
    return state.boardSelection;
  });
  assert.equal(selectedKey, '["64","alpha"]');
  row.focus();
  assert.equal(
    await row.evaluate((el) => el === document.activeElement),
    true,
    "the ticket row owns focus before loss",
  );
  const empty = board({ instanceId: "instance-b", sequence: 2 });
  response = cwResponse(empty);
  await until("selected ticket loss announcement", async () => {
    const visible = await pane.getByText("Ticket 64 for alpha is no longer on the board.", { exact: true }).count();
    return visible === 1;
  });
  assert.equal(await c.page.evaluate(() => document.activeElement?.classList.contains("plabel")), true);
  await assertAccessible(c.page, "board-selected-ticket-loss");
  await c.shot("board-selected-ticket-loss");

  const requestsAtLoss = cwRequests;
  await until(
    "a repeated same-generation poll does not repeat departure announcement",
    async () => cwRequests > requestsAtLoss,
  );
  assert.equal(await pane.getByText("Ticket 64 for alpha is no longer on the board.", { exact: true }).count(), 1);
});

test("duplicate ticket IDs keep independent selection, and authoritative loss preserves focus", async () => {
  const alpha = ticket({ ticketId: "64", client: "alpha" });
  const beta = ticket({ ticketId: "64", client: "beta" });
  let response = cwResponse(board({ tickets: [alpha, beta] }));
  let polls = 0;
  await c.page.route("**/api/cw*", (route) => {
    polls += 1;
    return route.fulfill({ json: response });
  });
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  const pane = c.page.locator(".squad-board");
  const alphaRow = pane.getByRole("button", { name: /alpha.*Ticket 64/ });
  const betaRow = pane.getByRole("button", { name: /beta.*Ticket 64/ });
  await alphaRow.waitFor();
  await betaRow.waitFor();
  await alphaRow.focus();
  await c.page.keyboard.press("Enter");
  assert.equal(await alphaRow.getAttribute("aria-expanded"), "true");
  await betaRow.click();
  assert.equal(await alphaRow.getAttribute("aria-expanded"), "false");
  assert.equal(await betaRow.getAttribute("aria-expanded"), "true");
  await c.page.keyboard.press("Control+Shift+O");
  assert.equal(await betaRow.evaluate((el) => el === document.activeElement), true);
  await betaRow.press("Space");
  assert.equal(await betaRow.getAttribute("aria-expanded"), "false");
  assert.equal(await betaRow.evaluate((el) => el === document.activeElement), true);

  const messagesBefore = await pane.locator("[aria-live='polite']").textContent();
  response = cwResponse(board({ sequence: 2, tickets: [alpha] }));
  await until("beta departure leaves alpha and does not announce an unselected ticket", async () => {
    return (
      (await pane.getByRole("button", { name: /alpha.*Ticket 64/ }).count()) === 1 &&
      (await pane.getByRole("button", { name: /beta.*Ticket 64/ }).count()) === 0
    );
  });
  assert.equal(await pane.locator("[aria-live='polite']").textContent(), messagesBefore);

  response = cwResponse(board({ sequence: 3, tickets: [alpha, beta] }));
  await until(
    "beta returns on a fresh pair",
    async () => (await pane.getByRole("button", { name: /beta.*Ticket 64/ }).count()) === 1,
  );
  await alphaRow.click();
  assert.equal(await alphaRow.getAttribute("aria-expanded"), "true");
  alphaRow.focus();
  response = cwResponse(board({ sequence: 4, tickets: [beta] }));
  await until("selected alpha loss is announced once and focus moves to beta", async () => {
    return (
      (await pane.getByText("Ticket 64 for alpha is no longer on the board.", { exact: true }).count()) === 1 &&
      (await betaRow.evaluate((el) => el === document.activeElement))
    );
  });
  assert.equal(await pane.getByText("Ticket 64 for beta is no longer on the board.", { exact: true }).count(), 0);
  assert.equal(await betaRow.getAttribute("aria-expanded"), "false");
  await assertAccessible(c.page, "duplicate-ticket-loss-focus");
  await c.shot("duplicate-ticket-loss-focus");
  const countAtLoss = polls;
  await until("same generation is polled again", async () => polls > countAtLoss);
  assert.equal(await pane.getByText("Ticket 64 for alpha is no longer on the board.", { exact: true }).count(), 1);
});

test("inserting rows above the viewport preserves the visible board row position", async () => {
  const tickets = Array.from({ length: 20 }, (_, index) => ticket({ ticketId: String(index + 1), client: "alpha" }));
  const initial = cwResponse(board({ tickets }));
  const updated = cwResponse(board({ sequence: 2, tickets: [ticket({ ticketId: "0", client: "alpha" }), ...tickets] }));
  await exerciseBoardScrollPreservation(c, initial, updated, assertAccessible);
});

test("session role identities become last known on failure and stay safe after reopen", async () => {
  const linked = ticket({
    ticketId: "64",
    client: "alpha",
    links: {
      stale: false,
      state: "matched",
      current: {
        parent: {
          label: "Orchestrator One",
          cwSessionId: "cw-parent",
          claudeSessionId: "daemon-parent-secret",
          surfaceRef: "surface-parent-secret",
        },
        worker: {
          label: "Worker One",
          cwSessionId: "cw-worker",
          claudeSessionId: "daemon-worker-secret",
          surfaceRef: "surface-worker-secret",
        },
      },
      historical: { parent: null, worker: null },
      targets: { parent: null, worker: null },
    },
  });
  let failed = false;
  await c.page.route("**/api/cw*", (route) =>
    failed
      ? route.fulfill({ status: 502, contentType: "application/json", body: "{}" })
      : route.fulfill({ json: cwResponse(board({ tickets: [linked] })) }),
  );
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  const pane = c.page.locator(".squad-board");
  const row = pane.getByRole("button", { name: /alpha.*Ticket 64/ });
  await row.waitFor();
  await row.click();
  await until("fresh descriptive roles", async () => {
    const text = (await pane.locator(".board-details").textContent()) ?? "";
    return text.includes("Current: Orchestrator One (cw-parent)") && text.includes("Current: Worker One (cw-worker)");
  });
  assert.equal((await pane.locator(".board-details").textContent()).includes("secret"), false);
  failed = true;
  await until("failed poll qualifies roles as last known", async () => {
    const text = (await pane.locator(".board-details").textContent()) ?? "";
    return (
      text.includes("Last known: Orchestrator One (cw-parent)") && text.includes("Last known: Worker One (cw-worker)")
    );
  });
  await c.shot("board-roles-last-known");
  await pane.getByRole("button", { name: "Close Squad board" }).click();
  await until("board closes", async () => (await c.page.locator(".squad-board").count()) === 0);
  await c.page.keyboard.press("Control+Shift+O");
  await pane.waitFor();
  await until("reopened roles remain last known", async () => {
    const text = (await pane.locator(".board-details").textContent()) ?? "";
    return (
      text.includes("Last known: Orchestrator One (cw-parent)") && text.includes("Last known: Worker One (cw-worker)")
    );
  });
  assert.equal((await pane.locator(".board-details").textContent()).includes("secret"), false);
  await assertAccessible(c.page, "board-roles-last-known");
});
