import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { validatePublishedTargets } from "../claude-agents.mjs";
import { createFeed } from "../cw_feed.mjs";
import { createBoard } from "../cw-board.mjs";
import { resolveSessionLinks } from "../cw-session-links.mjs";
import { pickPort } from "../ports.mjs";
import { boardRefreshProblem, verifiedRoleTarget } from "../public/lib/board/navigation.js";
import { fakeRun, makeAttemptGates } from "./cw-captures.mjs";
import { makeLinkCandidates } from "./cw-link-fixtures.mjs";
import { killProcess, tailOf } from "./e2e/display.mjs";
import { sleep, until } from "./e2e/flows.mjs";
import { makeTempHome } from "./e2e/temp-home.mjs";

const candidate = () => makeLinkCandidates();
const resolve = (input) =>
  resolveSessionLinks({ ticketId: "59", client: "client-a", peekRows: input.peek, sessions: input.sessions });

test("exact worker and corroborated parent identities verify with independent targets", () => {
  const result = resolve(candidate());
  assert.equal(result.state, "verified");
  assert.equal(result.current.worker.cwSessionId, "cw-worker-0001");
  assert.equal(result.current.worker.claudeSessionId, "11111111-1111-4111-8111-111111111111");
  assert.equal(result.current.worker.surfaceRef, "11111111");
  assert.equal(result.current.parent.cwSessionId, "cw-parent-0001");
  assert.equal(result.targets.parent.expectedSessionId, "22222222-2222-4222-8222-222222222222");
});

test("absent, malformed and prefix-only peek candidates never use task fallback", () => {
  for (const session of [undefined, "", "-", "missing", "cw-worker"]) {
    const input = candidate();
    input.peek = [{ ...input.peek[0], session }];
    assert.equal(resolve(input).state, "absent");
  }
});

test("duplicate peek rows are ambiguous even when both name the same worker", () => {
  const input = candidate();
  input.peek.push({ ...input.peek[0] });
  const result = resolve(input);
  assert.equal(result.state, "ambiguous");
  assert.deepEqual(result.current, { worker: null, parent: null });
});

test("parent status uses the exact active allowlist and keeps independent worker evidence", () => {
  for (const status of ["active", "idle", "backgrounded"]) {
    const input = candidate();
    input.sessions[1].status = status;
    assert.equal(resolve(input).state, "verified");
  }
  for (const status of ["paused", "Active", undefined, null, 7]) {
    const input = candidate();
    input.sessions[1].status = status;
    const result = resolve(input);
    assert.equal(result.state, "stale");
    assert.equal(result.current.worker.cwSessionId, "cw-worker-0001");
    assert.equal(result.targets.worker.surfaceRef, "11111111");
    assert.equal(result.current.parent, null);
    assert.equal(result.targets.parent, null);
  }
});

test("contrary reverse claims are ambiguous regardless of claimant role or status", () => {
  for (const role of [true, false, undefined]) {
    const input = candidate();
    input.sessions.push({
      id: "cw-other",
      worker_session_ids: ["cw-worker-0001"],
      is_orchestrator: role,
      status: "completed",
    });
    const result = resolve(input);
    assert.equal(result.state, "ambiguous");
    assert.equal(result.current.worker.cwSessionId, "cw-worker-0001");
    assert.equal(result.targets.worker.expectedSessionId, "11111111-1111-4111-8111-111111111111");
    assert.equal(result.current.parent, null);
    assert.equal(result.targets.parent, null);
  }
});

test("malformed candidates and contradictory worker identity fail closed as ambiguous", () => {
  const malformedPeek = candidate();
  malformedPeek.peek[0].session = 17;
  assert.equal(resolve(malformedPeek).state, "ambiguous");

  for (const change of [(worker) => (worker.client = "client-b"), (worker) => (worker.is_orchestrator = true)]) {
    const input = candidate();
    change(input.sessions[0]);
    const result = resolve(input);
    assert.equal(result.state, "ambiguous");
    assert.deepEqual(result.current, { worker: null, parent: null });
    assert.deepEqual(result.targets, { worker: null, parent: null });
  }
});

test("malformed forward edges and conflicting parent roles preserve only the worker", () => {
  const malformed = candidate();
  malformed.sessions[0].parent_session_id = 17;
  const malformedResult = resolve(malformed);
  assert.equal(malformedResult.state, "ambiguous");
  assert.equal(malformedResult.current.worker.cwSessionId, "cw-worker-0001");
  assert.equal(malformedResult.current.parent, null);

  const wrongRole = candidate();
  wrongRole.sessions[1].is_orchestrator = false;
  const roleResult = resolve(wrongRole);
  assert.equal(roleResult.state, "ambiguous");
  assert.equal(roleResult.current.worker.cwSessionId, "cw-worker-0001");
  assert.equal(roleResult.targets.worker.expectedSessionId, "11111111-1111-4111-8111-111111111111");
  assert.equal(roleResult.current.parent, null);
  assert.equal(roleResult.targets.parent, null);
});

test("cache completion handles publish positive links without a view read", async () => {
  const input = candidate();
  const gates = makeAttemptGates();
  const taskGate = gates.arm("tasks");
  const peekGate = gates.arm("peek");
  const sessionGate = gates.arm("sessions");
  const statusGate = gates.arm("status");
  const base = fakeRun(gates.overrides);
  const feed = createFeed({ run: base.run, now: () => 1_000_000 });
  const handles = feed.refreshDue();
  taskGate.resolve(input.tasks);
  peekGate.resolve(input.peek);
  sessionGate.resolve(input.sessions);
  statusGate.resolve({});
  await Promise.all(Object.values(handles));
  const board = (await feed.get()).board;
  assert.equal(board.roster.state, "paired");
  const ticket = board.clients.flatMap((client) => client.tickets)[0];
  assert.equal(ticket.links.state, "verified");
  assert.ok(ticket.links.targets.worker.bindingId);
  assert.ok(ticket.links.targets.parent.bindingId);
});

test("publication drops invalid Claude identities while retaining verified ownership", async () => {
  const input = candidate();
  input.sessions[1].claude_session_id = "22222222-2222-0222-8222-222222222222";
  const { run } = fakeRun({ tasks: () => input.tasks, peek: () => input.peek, sessions: () => input.sessions });
  const feed = createFeed({ run, now: () => 100 });
  const findTicket = (board) => board.clients.flatMap((client) => client.tickets)[0];
  const ticket = findTicket(validatePublishedTargets((await feed.get({ wait: true })).board));
  assert.deepEqual(ticket.links.current.parent, resolve(input).current.parent);
  assert.equal(ticket.links.targets.parent, null);
  assert.ok(ticket.links.targets.worker && findTicket((await feed.get()).board).links.targets.parent);
});

for (const [source, result] of /** @type {const} */ ([
  ["peek", "removed"],
  ["peek", "failed"],
  ["tasks", "newer"],
])) {
  test(`a waited read with ${result} ${source} evidence keeps the row but rejects its previous owner`, async () => {
    const input = candidate();
    const gates = makeAttemptGates();
    const first = { tasks: gates.arm("tasks"), peek: gates.arm("peek") };
    const other = source === "peek" ? "tasks" : "peek";
    const samples = source === "peek" ? [10, 10, 0, 0] : [0, 0, 10, 10];
    let clock = 10;
    const { run, calls } = fakeRun({ ...gates.overrides, sessions: () => input.sessions, status: () => ({}) });
    const feed = createFeed({ run, now: () => samples.shift() ?? clock, intervalMs: 100 });
    const initialRead = feed.get({ wait: true });
    first.tasks.resolve(input.tasks);
    first.peek.resolve(input.peek);
    const initial = await initialRead;
    const poll = (view) => ({
      latest: { board: view.board, generatedAt: Date.parse(view.generatedAt), requestStartedAt: 0 },
      outcome: { status: "success" },
    });
    const key = JSON.stringify(["59", "client-a"]);
    assert.ok(verifiedRoleTarget(poll(initial), key, "parent", 0));

    clock = 100;
    const gate = gates.arm(source);
    const waited = feed.get({ wait: true });
    if (result === "failed") gate.reject(new Error("Peek offline"));
    else gate.resolve(result === "removed" ? [] : input.tasks);
    const next = await waited;
    const otherCommand = other === "tasks" ? "dev-queue tasks --json" : "queue peek --json";
    assert.equal(calls.filter((call) => call === otherCommand).length, 1, "the other source was not due");
    assert.deepEqual(next.board.sources, initial.board.sources, "the committed sources are still fresh");
    assert.deepEqual(next.board.clients, initial.board.clients, "the committed row and label remain visible");
    assert.equal(next.board.latestSettlements[source].ok, result !== "failed");
    assert.equal(boardRefreshProblem(poll(next), 0), result === "failed" ? "unavailable" : "unpaired");
    assert.equal(verifiedRoleTarget(poll(next), key, "parent", 0), null);
  });
}

test("a waited HTTP read drains the Peek refresh started by another viewer", async (t) => {
  const { tasks, peek, sessions } = candidate();
  const cw = `#!/bin/sh
fixture_dir="$(dirname "$0")/.."
case "$*" in
  "dev-queue tasks --json") echo '${JSON.stringify(tasks)}' ;;
  "dev-queue status --json") echo '{}' ;;
  "session list --json")
    : > "$fixture_dir/sessions-held"
    while [ -d "$fixture_dir" ] && [ ! -f "$fixture_dir/release-sessions" ]; do sleep 0.05; done
    echo '${JSON.stringify(sessions)}' ;;
  "queue peek --json")
    if [ -f "$fixture_dir/first-peek" ]; then
      : > "$fixture_dir/peek-held"
      while [ -d "$fixture_dir" ] && [ ! -f "$fixture_dir/release-peek" ]; do sleep 0.05; done
      echo '[]'
    else
      : > "$fixture_dir/first-peek"
      echo '${JSON.stringify(peek)}'
    fi ;;
  *) exit 2 ;;
esac
`;
  const home = makeTempHome({ stubs: { cw } });
  const gate = (file) => join(home.dir, file);
  const port = await pickPort(0);
  const server = spawn(process.execPath, ["server.mjs"], {
    env: {
      ...process.env,
      PORT: String(port),
      COCKPIT_HOST: "127.0.0.1",
      COCKPIT_TOKEN: "test",
      COCKPIT_CONFIG: home.config,
      COCKPIT_SERVER_CONFIG: home.servers,
      COCKPIT_CW_INTERVAL_S: "5",
      PATH: `${home.stubs}${delimiter}${process.env.PATH}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    writeFileSync(gate("release-sessions"), "");
    writeFileSync(gate("release-peek"), "");
    await killProcess(server);
    rmSync(home.dir, { recursive: true, force: true });
  });
  const output = tailOf(server);
  await until("the isolated cw server starts", () => output().includes("cw-cockpit listening:"));
  const url = `http://127.0.0.1:${port}/api/cw?t=test`;
  const pending = fetch(`${url}&wait=1`, { signal: AbortSignal.timeout(15_000) }).then(async (response) => {
    assert.equal(response.status, 200);
    return response.json();
  });
  void pending.catch(() => {});
  await until("the first request holds Sessions", () => existsSync(gate("sessions-held")));
  await until("the first Peek call finishes", () => existsSync(gate("first-peek")));
  await sleep(5050);
  const ordinary = await fetch(url).then((response) => response.json());
  await until("the second viewer starts a held Peek refresh", () => existsSync(gate("peek-held")));
  writeFileSync(gate("release-sessions"), "");
  const settledEarly = await Promise.race([pending.then(() => true), sleep(400).then(() => false)]);
  assert.equal(settledEarly, false, "the waited read is still pending on the other viewer's Peek");
  writeFileSync(gate("release-peek"), "");
  const result = await pending;
  assert.ok(result.board.sources.peek.settledAt > ordinary.board.sources.peek.settledAt);
  assert.equal(result.board.clients[0].tickets[0].links.targets.parent, null);
});

test("roster A to B to A rotates bindings at publications without intermediate reads", async () => {
  const input = candidate();
  const workerB = {
    ...input.sessions[0],
    id: "cw-worker-0002",
    surface_ref: "33333333",
    claude_session_id: "33333333-3333-4333-8333-333333333333",
  };
  input.sessions[1].worker_session_ids.push(workerB.id);
  input.sessions.push(workerB);
  let peek = input.peek;
  const pending = { tasks: [], peek: [] };
  const base = fakeRun();
  const run = (args) => {
    const source =
      args[0] === "queue" ? "peek" : args[1] === "tasks" ? "tasks" : args[0] === "session" ? "sessions" : "status";
    if (source === "peek" || source === "tasks")
      return pending[source].shift() ?? (source === "peek" ? peek : input.tasks);
    if (source === "sessions") return Promise.resolve(input.sessions);
    if (source === "status") return Promise.resolve({});
    return base.run(args);
  };
  let now = 0;
  const feed = createFeed({ run, now: () => now, intervalMs: 1 });
  const initial = await feed.get({ wait: true });
  const findTicket = (view) => view.board.clients.flatMap((client) => client.tickets)[0];
  const firstBindings = findTicket(initial).links.targets;
  const publish = async (workerId, sourcePeek) => {
    now += 1;
    let resolveTasks;
    let resolvePeek;
    const tasksPromise = new Promise((resolve) => {
      resolveTasks = resolve;
    });
    const peekPromise = new Promise((resolve) => {
      resolvePeek = resolve;
    });
    pending.tasks.push(tasksPromise);
    pending.peek.push(peekPromise);
    peek = [{ ...sourcePeek[0], session: workerId }];
    const handles = feed.refreshDue();
    resolveTasks(input.tasks);
    resolvePeek(peek);
    await Promise.all(Object.values(handles));
  };
  await publish(workerB.id, input.peek);
  await publish(input.sessions[0].id, input.peek);
  const finalTicket = findTicket(await feed.get());
  assert.equal(finalTicket.links.current.worker.cwSessionId, input.sessions[0].id);
  assert.notEqual(finalTicket.links.targets.worker.bindingId, firstBindings.worker.bindingId);
  assert.notEqual(finalTicket.links.targets.parent.bindingId, firstBindings.parent.bindingId);
});

test("roster and sessions publications use one clock sample across the expiry boundary", () => {
  for (const expiring of ["roster", "sessions"]) {
    for (const at of [59, 60]) {
      const input = candidate();
      let clock = 0;
      let step = 0;
      const now = () => {
        const sampled = clock;
        clock += step;
        return sampled;
      };
      const board = createBoard({ now, intervalMs: 20 });
      const settle = (name, settledAt) =>
        board.settle(name, {
          ok: true,
          data: input[name],
          attemptAt: settledAt,
          settledAt,
          okAt: settledAt,
          error: null,
        });
      const pair = (settledAt) => {
        settle("tasks", settledAt);
        settle("peek", settledAt);
      };
      const links = (snapshot) => snapshot.clients[0].tickets[0].links;
      if (expiring === "roster") pair(0);
      else settle("sessions", 0);
      clock = 30;
      if (expiring === "roster") settle("sessions", 30);
      else pair(30);
      const first = links(board.snapshot(30));
      assert.equal(first.state, "verified");

      clock = at;
      step = 1;
      if (expiring === "roster") pair(58);
      else settle("sessions", 58);
      const published = board.snapshot(at);
      const next = links(published);
      assert.equal(published.roster.publishedAt, expiring === "roster" ? at : 30);
      assert.equal(clock, at + 1);
      assert.equal(next.state, "verified");
      for (const role of ["worker", "parent"]) {
        assert.equal(next.targets[role].bindingId === first.targets[role].bindingId, at < 60);
      }
    }
  }
});

test("cache reads restore fresh links with new bindings after a clock rollback", () => {
  const input = candidate();
  let clock = 0;
  const board = createBoard({ now: () => clock, intervalMs: 20 });
  for (const name of /** @type {const} */ (["tasks", "peek", "sessions"])) {
    board.settle(name, {
      ok: true,
      data: input[name],
      attemptAt: clock,
      settledAt: clock,
      okAt: clock,
      error: null,
    });
  }
  const links = (snapshot) => snapshot.clients[0].tickets[0].links;
  const initial = board.snapshot();
  assert.equal(links(initial).state, "verified");

  clock = initial.maxAgeMs;
  const expired = board.snapshot();
  assert.equal(expired.roster.stale, true);
  assert.equal(links(expired).stale, true);
  assert.deepEqual(links(expired).targets, { worker: null, parent: null });

  clock -= 1;
  const recovered = board.snapshot();
  assert.equal(recovered.sequence, initial.sequence);
  assert.deepEqual(recovered.roster, initial.roster);
  assert.deepEqual(recovered.sources, initial.sources);
  assert.equal(links(recovered).stale, false);
  assert.equal(links(recovered).state, "verified");
  assert.deepEqual(links(recovered).historical, { worker: null, parent: null });
  assert.deepEqual(links(recovered).current, links(initial).current);
  for (const role of ["worker", "parent"]) {
    assert.notEqual(links(recovered).targets[role].bindingId, links(initial).targets[role].bindingId);
  }
  assert.deepEqual(links(board.snapshot()).targets, links(recovered).targets);
});
