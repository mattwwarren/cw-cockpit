// Explicit B5 resource run. Never include this in the routine *.e2e.mjs glob.
// node --test --test-timeout=900000 test/e2e/board-measure.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { cpus, platform, release, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startHomeFixture } from "../board-art-fixtures.mjs";
import { boardListenerCounts, installBoardListenerProbe } from "./board-kit.mjs";
import { countedCw, installBoardWorkProbe, parityPack, revealBoard } from "./board-parity-kit.mjs";
import { openShell, sleep, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { paneInfo } from "./pane-kit.mjs";

const WINDOW_MS = 30_000;
const SETTLE_MS = 2_000;
const stages = ["harden", "plan", "impl", "review", "finalize"];
const tasks = Array.from({ length: 10 }, (_, i) => ({
  ticket_id: String(i + 1),
  client: "cockpit",
  status: "running",
  stage: stages[i % stages.length],
  attempts: i,
}));
const peek = tasks.map((row) => ({
  ticket: row.ticket_id,
  client: row.client,
  stage: row.stage,
  attempts: row.attempts,
  age_min: 2,
  idle_min: 0,
  recommend: "WAIT",
}));
const tally = (list) =>
  Object.fromEntries([...new Set(list)].map((key) => [key, list.filter((item) => item === key).length]));

async function setup(t) {
  const pack = await parityPack();
  const home = await startHomeFixture({ pack });
  t.after(() => home.close());
  const cache = await mkdtemp(join(tmpdir(), "cockpit-b5-measure-"));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const stub = await countedCw(t, tasks, peek);
  const c = await launchCockpit({
    workspaceDirs: ["alpha"],
    launchers: [{ id: "sh", label: "Shell", command: null }],
    stubs: stub.stubs,
    displaySize: { width: 2080, height: 1240 },
    contentSize: { width: 1920, height: 1080 },
    env: { COCKPIT_ART_URL: home.url, XDG_CACHE_HOME: cache },
  });
  t.after(() => c.close());
  const { page } = c;
  await installBoardListenerProbe(page);
  await page.reload();
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  const counts = await installBoardWorkProbe(page);
  const requests = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (["/api/cw", "/api/agents", "/api/terminals"].includes(url.pathname))
      requests.push(url.pathname + (url.searchParams.get("board") === "0" ? " rail" : ""));
    else if (url.pathname.startsWith("/api/board-art/")) requests.push("/api/board-art");
  });
  for (let i = 0; i < 24; i++) await openShell(c, "alpha");
  const sessions = () => c.tmux(["list-sessions", "-F", "#{session_name}"]).trim().split("\n").sort();
  const original = sessions();
  assert.equal(new Set(original).size, 24);
  const assertSessions = async () => {
    assert.deepEqual(sessions(), original);
    for (const name of original) assert.equal((await paneInfo(c, `tmux:${name}`)).wsOpen, true);
  };
  await assertSessions();
  if (await page.locator("#cockpit").evaluate((el) => /** @type {HTMLDetailsElement} */ (el).open))
    await page.locator("#cockpit summary").click();
  await page.locator("#treecollapse").click();
  const terminalTab = page.locator("#tabs .tab.active");
  await terminalTab.evaluate((el) => (el.dataset.measureTerminal = "true"));
  const activateTerminal = () => page.locator("[data-measure-terminal]").click();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const sample = async () => {
    const processes = await c.app.evaluate(({ app, BrowserWindow }) => ({
      renderer: BrowserWindow.getAllWindows()[0].webContents.getOSProcessId(),
      metrics: app.getAppMetrics(),
    }));
    const renderer = processes.metrics.find((entry) => entry.pid === processes.renderer);
    assert.ok(renderer);
    const metrics = Object.fromEntries(
      (await cdp.send("Performance.getMetrics")).metrics.map((entry) => [entry.name, entry.value]),
    );
    return {
      at: Date.now(),
      cpu: renderer.cpu.percentCPUUsage,
      aggregateCPU: processes.metrics.reduce((sum, entry) => sum + entry.cpu.percentCPUUsage, 0),
      rssKiB: renderer.memory.workingSetSize,
      heapBytes: metrics.JSHeapUsedSize,
      nodes: metrics.Nodes,
      styles: metrics.RecalcStyleCount,
      work: await counts(),
      listeners: await boardListenerCounts(page),
      requests: requests.length,
      calls: (await stub.calls()).length,
    };
  };
  return { c, page, pack, home, counts, stub, requests, cdp, sample, assertSessions, activateTerminal };
}

test("24 idle shells: three real-time windows per board state", async (t) => {
  const { c, page, pack, home, counts, stub, requests, sample, assertSessions, activateTerminal } = await setup(t);
  const report = {
    host: { platform: platform(), release: release(), cpu: cpus()[0].model, logicalCpus: cpus().length },
    revision: pack.index.revision,
    assets: pack.assets.size,
    windowMs: WINDOW_MS,
    settleMs: SETTLE_MS,
    runs: [],
    retention: [],
    summary: {},
  };
  const dir = join("test-results", "board-measure");
  await mkdir(dir, { recursive: true });
  const path = join(dir, "metrics.json");
  const save = () => writeFile(path, JSON.stringify(report, null, 2));
  async function measure(state, cycle) {
    await assertSessions();
    assert.equal(await page.locator(".tabview.active .squad-board").count(), state === "visible" ? 1 : 0);
    assert.equal(await page.locator(".squad-board").count(), state === "visible" || state === "hidden" ? 1 : 0);
    await sleep(SETTLE_MS);
    const before = await sample();
    await sleep(WINDOW_MS);
    const after = await sample();
    const seconds = (after.at - before.at) / 1000;
    const run = {
      state,
      cycle,
      seconds,
      before,
      after,
      drawsPerSecond: (after.work.paints - before.work.paints) / seconds,
      callbacksPerSecond: (after.work.delivered - before.work.delivered) / seconds,
      stylesPerSecond: (after.styles - before.styles) / seconds,
      requests: tally(requests.slice(before.requests, after.requests)),
      sources: tally((await stub.calls()).slice(before.calls, after.calls)),
    };
    report.runs.push(run);
    await save();
    t.diagnostic(
      JSON.stringify({
        state,
        cycle,
        cpu: after.cpu,
        rssKiB: after.rssKiB,
        heapBytes: after.heapBytes,
        drawsPerSecond: run.drawsPerSecond,
        stylesPerSecond: run.stylesPerSecond,
        requests: run.requests,
        sources: run.sources,
      }),
    );
    if (state === "visible") assert.ok(run.drawsPerSecond > 0);
    else {
      assert.equal(run.drawsPerSecond, 0);
      assert.equal(run.callbacksPerSecond, 0);
    }
    const cwReads = (run.requests["/api/cw"] ?? 0) + (run.requests["/api/cw rail"] ?? 0);
    assert.ok(cwReads >= 5 && cwReads <= 7, `shared reads: ${cwReads}`);
    assert.equal(run.requests[state === "visible" || state === "hidden" ? "/api/cw" : "/api/cw rail"], cwReads);
    assert.equal(Object.keys(run.sources).length, 4);
    for (const count of Object.values(run.sources)) assert.ok(count >= 1 && count <= 2);
    await assertSessions();
  }

  report.retention.push({ state: "initial", sample: await sample() });
  for (let cycle = 1; cycle <= 3; cycle++) await measure("absent", cycle);
  for (let cycle = 1; cycle <= 3; cycle++) {
    await revealBoard(page);
    await page.locator(".board-row").first().waitFor();
    const beforePaint = (await counts()).paints;
    await until("warm art draws", async () => home.counts.assets > 0 && (await counts()).paints > beforePaint + 8);
    if (cycle === 1) await c.shot("visible");
    await measure("visible", cycle);
    await activateTerminal();
    await measure("hidden", cycle);
    await revealBoard(page);
    await page.getByRole("button", { name: "Close Squad board" }).click();
    await activateTerminal();
    await measure("closed", cycle);
    const postClose = await sample();
    assert.equal(postClose.listeners.active, 0);
    assert.equal(postClose.work.schedules - postClose.work.canceled - postClose.work.delivered, 0);
    report.retention.push({ state: "closed", cycle, sample: postClose });
    await save();
  }
  for (const state of ["absent", "visible", "hidden", "closed"]) {
    const group = report.runs.filter((run) => run.state === state);
    const values = (get) => {
      const [min, median, max] = group.map(get).sort((a, b) => a - b);
      return { min, median, max };
    };
    report.summary[state] = {
      cpu: values((run) => run.after.cpu),
      aggregateCPU: values((run) => run.after.aggregateCPU),
      rssKiB: values((run) => run.after.rssKiB),
      heapBytes: values((run) => run.after.heapBytes),
      drawsPerSecond: values((run) => run.drawsPerSecond),
      callbacksPerSecond: values((run) => run.callbacksPerSecond),
      stylesPerSecond: values((run) => run.stylesPerSecond),
      nodes: values((run) => run.after.nodes),
      cwReads: values((run) => (run.requests["/api/cw"] ?? 0) + (run.requests["/api/cw rail"] ?? 0)),
      agentsReads: values((run) => run.requests["/api/agents"] ?? 0),
      terminalReads: values((run) => run.requests["/api/terminals"] ?? 0),
      artReads: values((run) => run.requests["/api/board-art"] ?? 0),
      sourceCalls: values((run) => Object.values(run.sources).reduce((sum, count) => sum + count, 0)),
    };
  }
  await save();
  t.diagnostic(`Measurement evidence: ${path}`);
});

// Investigate whether natural CDP node/heap changes are still retained after collection.
// These short diagnostic samples are outside the twelve timed windows.
test("24 idle shells post-close retention GC control", async (t) => {
  const { page, home, counts, cdp, sample, assertSessions, activateTerminal } = await setup(t);
  const retained = [];
  const collect = async (state, cycle) => {
    await sleep(SETTLE_MS);
    const natural = await sample();
    await cdp.send("HeapProfiler.collectGarbage");
    const collected = await sample();
    retained.push({ state, cycle, natural, collected });
    assert.equal(collected.listeners.active, 0);
    assert.equal(collected.work.schedules - collected.work.delivered - collected.work.canceled, 0);
  };
  await collect("initial", 0);
  for (let cycle = 1; cycle <= 3; cycle++) {
    await revealBoard(page);
    await page.locator(".board-row").first().waitFor();
    const initialPaints = (await counts()).paints;
    await until(
      "art ready in diagnostic",
      async () => home.counts.assets > 0 && (await counts()).paints > initialPaints + 8,
    );
    await activateTerminal();
    await revealBoard(page);
    await page.getByRole("button", { name: "Close Squad board" }).click();
    await activateTerminal();
    await assertSessions();
    await collect("closed", cycle);
  }
  const dir = join("test-results", "board-measure");
  await mkdir(dir, { recursive: true });
  const path = join(dir, "retention-gc.json");
  await writeFile(path, JSON.stringify(retained, null, 2));
  t.diagnostic(`Post-collection retention evidence: ${path}`);
});
