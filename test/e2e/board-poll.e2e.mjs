// Ordinary reads omit board history until a board pane exists, including when hidden.
// Crossing a close/open with a rail-only response retains selection and marks its facts last known.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cwResponse, board as makeBoard } from "../board-fixtures.mjs";
import { assertAccessible } from "./axe.mjs";
import { boardPollState, holdNextResponse } from "./board-kit.mjs";
import { navigationCwResponse } from "./board-navigation-kit.mjs";
import { countedCw, revealBoard } from "./board-parity-kit.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("shared HTTP poll selects its payload from pane presence", async (t) => {
  const history = Array.from({ length: 1000 }, (_, i) => ({
    ticket_id: String(i),
    client: "cockpit",
    status: "completed",
    disposition: "shipped",
  }));
  const stub = await countedCw(t, history);
  const c = await launchCockpit({
    workspaceDirs: ["alpha"],
    launchers: [{ id: "sh", label: "Shell", command: null }],
    stubs: stub.stubs,
  });
  t.after(() => c.close());
  const { page } = c;
  const token = new URL(page.url()).searchParams.get("t");
  const read = (query) => page.request.get(new URL(`/api/cw?t=${token}&${query}`, page.url()).href);
  const [full, rail] = await Promise.all([read("wait=1"), read("wait=1&board=0")]);
  assert.equal(full.status(), 200);
  assert.equal(rail.status(), 200);
  const { board, generatedAt: fullAt, ...fullRail } = await full.json();
  const { generatedAt: railAt, ...onlyRail } = await rail.json();
  assert.equal(board.terminalEvidence.length, 1000);
  assert.equal(Object.hasOwn(onlyRail, "board"), false);
  assert.deepEqual(onlyRail, fullRail);
  assert.ok(fullAt && railAt);
  const fullBytes = (await full.body()).length,
    railBytes = (await rail.body()).length;
  t.diagnostic(`HTTP ${fullBytes} vs ${railBytes} bytes (ratio ${(fullBytes / railBytes).toFixed(1)})`);
  assert.ok(railBytes < fullBytes / 100);
  // Only the exact opt-out value changes the public HTTP response shape.
  for (const query of ["wait=1&board=1", "wait=1&board="]) {
    const response = await read(query);
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).board.terminalEvidence.length, history.length);
  }
  assert.equal((await stub.calls()).length, 4);
  await openShell(c, "alpha");

  const ordinary = () =>
    page.waitForResponse(
      (r) => {
        const url = new URL(r.url());
        return url.pathname === "/api/cw" && !url.searchParams.has("wait");
      },
      { timeout: 7000 },
    );
  const check = async (pending, required) => {
    const response = await pending;
    assert.equal(new URL(response.url()).searchParams.get("board"), required ? null : "0");
    assert.equal(Object.hasOwn(await response.json(), "board"), required);
  };
  await check(ordinary(), false);
  const pending = ordinary();
  await revealBoard(page);
  await check(pending, true);
  await page.locator("#tabs .tab").filter({ hasNotText: "Squad board" }).first().click();
  await check(ordinary(), true);
  await revealBoard(page);
  await page.getByRole("button", { name: "Close Squad board" }).click();
  await check(ordinary(), false);
  const sessions = c.tmux(["list-sessions", "-F", "#{session_name}"]).trim().split("\n");
  assert.equal(sessions.length, 1);
  await revealBoard(page);
  await page.locator("#tabs .tab").filter({ hasNotText: "Squad board" }).first().click();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("cockpit.layout.v1")));
  assert.equal(saved.tabs.length, 2);
  assert.equal(saved.tabs[saved.active].root.k, "tmux");
  await page.reload();
  await page.locator(".tabview:not(.active) .squad-board").waitFor({ state: "attached" });
  await check(ordinary(), true);
  assert.deepEqual(c.tmux(["list-sessions", "-F", "#{session_name}"]).trim().split("\n"), sessions);
});

test("rail-only response crossing reveal preserves cached rows as loading", async (t) => {
  const c = await launchCockpit();
  t.after(() => c.close());
  const { page } = c;
  const body = navigationCwResponse({ parentSurface: "11111111" });
  let current = body;
  const { board, ...rail } = body;
  await page.route("**/api/cw?*", (route) =>
    route.fulfill({
      json: new URL(route.request().url()).searchParams.get("board") === "0" ? rail : current,
    }),
  );
  await revealBoard(page);
  const row = page.getByRole("button", { name: /alpha.*Ticket 67/ });
  await row.waitFor();
  await row.click();
  assert.equal(await page.getByRole("button", { name: /Open orchestrator/ }).isEnabled(), true);
  const full = holdNextResponse(page, "**/api/cw?t=*", () => body);
  t.after(() => full.release());
  await until("shared poll reaches held full response", full.entered);
  await full.arrived();
  await full.remove();
  await page.getByRole("button", { name: "Close Squad board" }).click();
  const oldOrdinal = (await boardPollState(page)).cwOrdinal;
  full.release();
  await until("full observation accepted after close", async () => (await boardPollState(page)).cwOrdinal > oldOrdinal);
  const held = holdNextResponse(page, "**/api/cw?board=0&*", () => rail);
  t.after(() => held.release());
  await until("shared poll reaches held held response", held.entered);
  await held.arrived();
  await held.remove();
  await revealBoard(page);
  await held.release();
  await page
    .locator(".board-banner")
    .filter({ hasText: /Loading.*last known/ })
    .waitFor({ timeout: 3000 });
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  assert.equal(await page.getByRole("button", { name: /Open orchestrator/ }).isDisabled(), true);
  await assertAccessible(page, "board-gap-loading");
  await c.shot("board-gap-loading");
  await until("fresh board resumes at same generation", async () => (await boardPollState(page)).cwOrdinal > 0);
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  assert.equal(await page.getByRole("button", { name: /Open orchestrator/ }).isEnabled(), true);
  await assertAccessible(page, "board-gap-recovery");
  await c.shot("board-gap-recovery");
  assert.equal(await page.locator(".board-legend-status").isHidden(), true);

  // A response from before a later rail-only interval may not overwrite recovery.
  const obsolete = holdNextResponse(page, "**/api/cw?t=*", () => cwResponse(makeBoard({ sequence: 2 })));
  t.after(() => obsolete.release());
  await until("shared poll reaches held obsolete response", obsolete.entered);
  await obsolete.arrived();
  await obsolete.remove();
  await page.getByRole("button", { name: "Close Squad board" }).click();
  await until("closed rail-only observation", async () => (await boardPollState(page)).cwOrdinal === 0);
  await revealBoard(page);
  await until("newer full observation after reopening", async () => (await boardPollState(page)).cwOrdinal > 0);
  const recoveredOrdinal = (await boardPollState(page)).cwOrdinal;
  const lateResponse = page.waitForResponse("**/api/cw?t=*");
  obsolete.release();
  await (await lateResponse).finished();
  await row.focus();
  assert.equal((await boardPollState(page)).cwOrdinal, recoveredOrdinal);
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator(".squad-board [aria-live='polite']").textContent(), "");
  assert.equal(await page.locator(".board-legend-status").isHidden(), true);

  current = cwResponse(
    makeBoard({
      sequence: 2,
      terminalEvidence: [{ ticketId: "67", client: "alpha", status: "completed", disposition: "shipped" }],
    }),
  );
  await row.waitFor({ state: "detached" });
  const notice = page.locator(".squad-board [aria-live='polite']");
  assert.equal(await notice.textContent(), "Ticket 67 for alpha is no longer on the board.");
  await page.locator(".board-legend-status").filter({ hasText: "Completed: alpha · Ticket 67" }).waitFor();
  assert.equal(await page.locator(".squad-board h2").evaluate((el) => el === document.activeElement), true);
  await assertAccessible(page, "board-gap-departure");
  await c.shot("board-gap-departure");
});
