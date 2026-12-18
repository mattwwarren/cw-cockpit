// Squad board list acceptance flow.
// - A provisional feed restart updates ticket facts but preserves the last usable Status gate as stale.
// - A fresh Status observation can clear that gate without changing ticket identity.
// - Authoritative selected-ticket loss announces once and moves focus to the heading.
// - Ticket attention and order are independent of Status gates, and gate changes preserve focus.
// - Polls preserve selected disclosure text, surviving viewport anchors and visible focus.
// - A disconnect qualifies retained facts as stale while open and on the first reopen.
// - A rejected publication updates the rail, retains disclosure and focus through reopen, and recovers at the same sequence.
// - A held-peer failure leaves paired departures and waiting intact.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { CW_BOARD_POLLED_EVENT } from "../../public/lib/events.js";
import { board, cwResponse, linkedBoardResponse, ticket } from "../board-fixtures.mjs";
import { assertAccessible } from "./axe.mjs";
import {
  boardListenerCounts,
  boardPollState,
  exerciseBoardScrollPreservation,
  installBoardListenerProbe,
} from "./board-kit.mjs";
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
  const live = pane.locator("[aria-live='polite']");
  await live.evaluate((el) => {
    Reflect.set(el, "announcements", 0);
    new MutationObserver((changes) => {
      Reflect.set(el, "announcements", Reflect.get(el, "announcements") + changes.length);
    }).observe(el, { childList: true });
  });
  const empty = board({ instanceId: "instance-b", sequence: 2 });
  empty.latestSettlements.tasks = { ok: false, attemptAt: 30, settledAt: 30, error: "newer Tasks failure" };
  response = cwResponse(empty);
  await until("selected ticket loss announcement", async () => {
    const visible = await pane.getByText("Ticket 64 for alpha is no longer on the board.", { exact: true }).count();
    return visible === 1;
  });
  await pane.getByText("Ticket data unavailable · Tasks unavailable: newer Tasks failure", { exact: true }).waitFor();
  assert.equal(await row.count(), 0);
  assert.equal(await c.page.evaluate(() => document.activeElement?.classList.contains("plabel")), true);
  await assertAccessible(c.page, "board-selected-ticket-loss");
  await c.shot("board-selected-ticket-loss");

  const requestsAtLoss = cwRequests;
  const ordinalAtLoss = (await boardPollState(c.page)).cwOrdinal;
  await until(
    "a repeated same-generation poll does not repeat departure announcement",
    async () => (await boardPollState(c.page)).cwOrdinal > ordinalAtLoss,
  );
  assert.ok(cwRequests > requestsAtLoss);
  assert.equal(await live.evaluate((el) => Reflect.get(el, "announcements")), 1);
});

test("duplicate ticket IDs keep independent selection, and authoritative loss preserves focus", async () => {
  const alpha = ticket({ ticketId: "64", client: "alpha" });
  const beta = ticket({ ticketId: "64", client: "beta", recommend: "STOP" });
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

  const gateUpdate = board({ sequence: 2, tickets: [alpha, beta] });
  gateUpdate.clients[1].attention = "blocked";
  gateUpdate.clients.reverse();
  response = cwResponse(gateUpdate);
  const ordinal = (await boardPollState(c.page)).cwOrdinal;
  await until("changed gate published", async () => (await boardPollState(c.page)).cwOrdinal > ordinal);
  assert.deepEqual(await pane.locator(".board-client").allTextContents(), ["alpha", "beta"]);
  assert.equal(await betaRow.evaluate((el) => el === document.activeElement), true);
  await betaRow.press("Enter");
  const gate = (label) =>
    pane
      .locator(".board-details:visible .board-fact", {
        has: c.page.getByText(label, { exact: true }),
      })
      .locator("dd");
  assert.equal(await gate("Client gate").textContent(), "blocked");
  assert.equal(await gate("Attention").textContent(), "needs_you");
  assert.equal(await betaRow.locator(".board-attention").textContent(), "needs_you");
  assert.equal(await alphaRow.locator(".board-attention").textContent(), "fine");
  const selection = await gate("Attention").evaluateHandle((el) => {
    const text = el.firstChild;
    getSelection().setBaseAndExtent(text, 0, text, text.textContent.length);
    return { text, status: document.querySelector('.board-row[aria-expanded="true"] .board-status').firstChild };
  });
  const selectionOrdinal = (await boardPollState(c.page)).cwOrdinal;
  await until(
    "shared poll with unchanged disclosure text",
    async () => (await boardPollState(c.page)).cwOrdinal > selectionOrdinal,
  );
  assert.equal(
    await selection.evaluate(
      ({ text }) => getSelection().anchorNode === text && getSelection().toString() === "needs_you",
    ),
    true,
  );
  assert.equal(await selection.evaluate(({ status }) => status.isConnected), true);
  await selection.dispose();
  await betaRow.press("Space");

  const messagesBefore = await pane.locator("[aria-live='polite']").textContent();
  response = cwResponse(board({ sequence: 3, tickets: [alpha] }));
  await until("beta departure leaves alpha and does not announce an unselected ticket", async () => {
    return (
      (await pane.getByRole("button", { name: /alpha.*Ticket 64/ }).count()) === 1 &&
      (await pane.getByRole("button", { name: /beta.*Ticket 64/ }).count()) === 0
    );
  });
  assert.equal(await pane.locator("[aria-live='polite']").textContent(), messagesBefore);

  response = cwResponse(board({ sequence: 4, tickets: [alpha, beta] }));
  await until(
    "beta returns on a fresh pair",
    async () => (await pane.getByRole("button", { name: /beta.*Ticket 64/ }).count()) === 1,
  );
  await alphaRow.click();
  assert.equal(await alphaRow.getAttribute("aria-expanded"), "true");
  alphaRow.focus();
  response = cwResponse(board({ sequence: 5, tickets: [beta] }));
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
  const lossOrdinal = (await boardPollState(c.page)).cwOrdinal;
  await until("same generation is polled again", async () => (await boardPollState(c.page)).cwOrdinal > lossOrdinal);
  assert.ok(polls > countAtLoss);
  assert.equal(await pane.getByText("Ticket 64 for alpha is no longer on the board.", { exact: true }).count(), 1);
});

test("scrolled removals and inserts preserve the surviving anchor and keep successor focus visible", async () => {
  const row = (ticketId) => ticket({ ticketId, client: "alpha" });
  const tickets = Array.from({ length: 40 }, (_, index) => row(String(index + 10)));
  const remaining = [row("00"), row("01"), row("02"), ...tickets.filter(({ ticketId }) => ticketId !== "19")];
  const initial = cwResponse(board({ tickets }));
  const updated = cwResponse(board({ sequence: 2, tickets: remaining }));
  const inserted = Array.from({ length: 24 }, (_, index) => row(`21-${index + 10}`));
  const afterFocusLoss = cwResponse(
    board({ sequence: 3, tickets: [...remaining.filter(({ ticketId }) => ticketId !== "21"), ...inserted] }),
  );
  await exerciseBoardScrollPreservation(c, initial, updated, afterFocusLoss, assertAccessible);
});

test("session role identities become last known on failure and stay safe after reopen", async () => {
  let response = linkedBoardResponse(1);
  let transportFailed = false;
  await c.page.route("**/api/cw*", (route) =>
    transportFailed ? route.fulfill({ status: 502, json: {} }) : route.fulfill({ json: response }),
  );
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  const pane = c.page.locator(".squad-board");
  const row = pane.getByRole("button", { name: /alpha.*Ticket 64/ });
  const details = pane.locator(".board-details:visible");
  const live = pane.locator("[aria-live='polite']");
  const banner = (message) => pane.getByText(`Disconnected: ${message}`, { exact: true }).waitFor();
  const assertRoles = async (label) => {
    await until(
      `${label} descriptive roles`,
      async () =>
        (await details.getByText(`${label}: Orchestrator One (cw-parent)`, { exact: true }).isVisible()) &&
        (await details.getByText(`${label}: Worker One (cw-worker)`, { exact: true }).isVisible()),
    );
    assert.equal((await details.textContent()).includes("secret"), false);
  };
  const reopen = async () => {
    await pane.getByRole("button", { name: "Close Squad board" }).click();
    await pane.waitFor({ state: "detached" });
    await c.page.keyboard.press("Control+Shift+O");
    await pane.waitFor();
  };
  await row.click();
  await assertRoles("Current");
  const assertStaleFacts = async () => {
    const values = await details.locator("dd").allTextContents();
    for (const value of ["running", "blocked", "Yes", "maintenance", "operator hold"])
      assert.ok(values.includes(`${value} · Stale`), `${value} is marked stale`);
    assert.equal(await row.locator(".board-status").textContent(), "running · Stale");
  };
  await c.page.evaluate(async (eventName) => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
    const { state } = await import(new URL("core/state.js", base).href);
    const polls = [];
    Reflect.set(window, "__publicationPolls", polls);
    window.addEventListener(eventName, () => {
      const { outcome, latest, rows, clients, departed } = state.boardPoll;
      polls.push({
        phase: state.cw.clientNames?.[0],
        departed: departed.length,
        rail: { ...state.cwPoll },
        outcome: { ...outcome },
        acceptedOrdinal: latest.requestOrdinal,
        ticket: latest.board?.clients[0]?.tickets[0]?.ticketId,
        retainedTicket: rows?.get('["64","alpha"]')?.ticket.ticketId,
        retainedGate: clients?.get("alpha")?.tag,
      });
    });
  }, CW_BOARD_POLLED_EVENT);
  const polls = () => c.page.evaluate(() => Reflect.get(window, "__publicationPolls"));
  const candidate = board({ sequence: 2 });
  const invalidPublication = "board.roster.publishedAt: invalid timestamp";
  response = {
    ...cwResponse({ ...candidate, roster: { ...candidate.roster, publishedAt: null } }),
    clientNames: ["rejected"],
  };
  await banner(invalidPublication);
  await assertRoles("Last known");
  const observed = (await polls()).find((poll) => poll.phase === "rejected");
  assert.ok(observed, "the synchronous listener observed the committed rail and board state");
  assert.deepEqual(observed.rail, { status: "success", requestOrdinal: observed.outcome.requestOrdinal, error: null });
  assert.equal(observed.outcome.status, "failure");
  assert.match(observed.outcome.error, /board\.roster\.publishedAt/);
  assert.ok(observed.acceptedOrdinal < observed.outcome.requestOrdinal);
  assert.deepEqual([observed.ticket, observed.retainedTicket, observed.retainedGate], ["64", "64", "maintenance"]);
  await assertStaleFacts();
  await assertAccessible(c.page, "board-invalid-publication");
  await c.shot("board-roles-last-known");
  assert.equal(await live.textContent(), "");
  assert.ok(await row.evaluate((el) => el === document.activeElement));
  await reopen();
  await banner(invalidPublication);
  await assertRoles("Last known");
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  assert.equal(await live.textContent(), "");
  assert.ok(await row.evaluate((el) => el === document.activeElement));

  response = { ...cwResponse(candidate), clientNames: ["recovered"] };
  await pane.getByText("No active tickets.", { exact: true }).waitFor();
  assert.equal(await live.textContent(), "Ticket 64 for alpha is no longer on the board.");
  assert.ok(await pane.getByRole("heading", { name: "Squad board" }).evaluate((el) => el === document.activeElement));
  const settled = await polls();
  const rejected = settled.filter((poll) => poll.phase === "rejected");
  assert.equal(new Set(rejected.map((poll) => poll.outcome.requestOrdinal)).size, rejected.length);
  assert.deepEqual(
    settled.filter((poll) => poll.departed).map((poll) => [poll.phase, poll.departed]),
    [["recovered", 1]],
  );
  response = linkedBoardResponse(3);
  await row.click();
  await assertRoles("Current");
  transportFailed = true;
  await banner("HTTP 502");
  await assertRoles("Last known");
  await assertStaleFacts();
  await reopen();
  await banner("HTTP 502");
  await assertRoles("Last known");
  await assertStaleFacts();
  await assertAccessible(c.page, "board-roles-last-known");
});

test("an unopened board has no subscriptions, and cached reopen seeds the last live paired poll", async () => {
  await installBoardListenerProbe(c.page);
  const pending = ticket({ ticketId: "64", client: "alpha", status: "pending" });
  const paired = board({ tickets: [pending] });
  const diagnostic = structuredClone(paired);
  diagnostic.latestSettlements.tasks = { ok: false, attemptAt: 20, settledAt: 20, error: "Tasks failed" };
  let release;
  const held = new Promise((resolve) => (release = resolve));
  let hold = false;
  await c.page.route("**/api/cw*", async (route) => {
    if (hold) await held;
    await route.fulfill({ json: cwResponse(hold ? diagnostic : paired) });
  });
  await c.page.reload();
  await until("fresh board pair cached", async () => (await boardPollState(c.page)).instanceId === paired.instanceId);
  assert.deepEqual(await boardListenerCounts(c.page), { active: 0, added: 0, removed: 0 });
  await c.page.keyboard.press("Control+Shift+O");
  const pane = c.page.locator(".squad-board");
  const row = pane.getByRole("button", { name: /alpha.*Ticket 64/ });
  await row.click();
  await row.getByText("Waiting: Transit", { exact: true }).waitFor();
  hold = true;
  try {
    await pane.getByRole("button", { name: "Close Squad board" }).click();
    await c.page.keyboard.press("Control+Shift+O");
    assert.equal(await row.locator(".board-wait").textContent(), "Waiting: Transit");
    release();
    await pane.locator(".board-banner").filter({ hasText: "Tasks unavailable: Tasks failed" }).waitFor();
    const assertTransit = async () => {
      assert.equal(await row.locator(".board-wait").textContent(), "Waiting: Transit");
      assert.equal(
        await pane
          .locator(".board-details:visible dd")
          .filter({ hasText: /^Transit$/ })
          .count(),
        1,
      );
      assert.equal(await pane.locator("[aria-live='polite']").textContent(), "");
    };
    await assertTransit();
    const ordinal = (await boardPollState(c.page)).cwOrdinal;
    await until("diagnostic replay delivered", async () => (await boardPollState(c.page)).cwOrdinal > ordinal);
    await assertTransit();
    await assertAccessible(c.page, "board-waiting-with-diagnostic");
    await c.shot("board-waiting-with-diagnostic");
  } finally {
    release();
  }
});
