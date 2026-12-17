import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { pickPort } from "../ports.mjs";
import { makePack, startHomeFixture } from "./board-art-fixtures.mjs";
import { killProcess, tailOf } from "./e2e/display.mjs";
import { until } from "./e2e/flows.mjs";
import { makeTempHome } from "./e2e/temp-home.mjs";
import { rawRequest } from "./http-fixtures.mjs";

test("board art HTTP adapter validates routes and returns verified pack bytes", async (t) => {
  const pack = makePack();
  const home = await startHomeFixture({ pack });
  t.after(() => home.close());
  const port = await pickPort(0);
  const cockpit = makeTempHome({});
  const host = "127.0.0.1";
  const token = "art-api-test-token";
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(COCKPIT_|NODE_OPTIONS$|TMUX(?:_PANE)?$)/.test(key)),
  );
  const server = spawn(process.execPath, ["server.mjs"], {
    env: {
      ...inherited,
      PORT: String(port),
      COCKPIT_HOST: host,
      COCKPIT_TOKEN: token,
      COCKPIT_ART_URL: home.url,
      COCKPIT_CONFIG: cockpit.config,
      COCKPIT_SERVER_CONFIG: cockpit.servers,
      COCKPIT_TMUX_SOCKET: `cockpit-art-api-${port}`,
      TMUX_TMPDIR: cockpit.tmuxDir,
      COCKPIT_SESSION_RECORDS: cockpit.sessionRecords,
      COCKPIT_CLAUDE_SESSIONS: cockpit.claudeSessions,
      XDG_CACHE_HOME: join(cockpit.dir, "cache"),
      PATH: `${cockpit.stubs}${delimiter}${process.env.PATH ?? ""}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    if (server.pid) await killProcess(server);
    rmSync(cockpit.dir, { recursive: true, force: true });
  });
  const output = tailOf(server);
  let spawnError;
  server.once("error", (error) => {
    spawnError = error;
  });
  await until("the isolated Cockpit server to listen", () => {
    if (spawnError) throw spawnError;
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error(`Cockpit exited before listening\n${output().replaceAll(token, "[redacted]")}`);
    }
    return output().includes("cw-cockpit listening:");
  });
  const call = (path, method = "GET") => rawRequest({ host, port, path, method });
  const indexRoute = "/api/board-art/index.json";
  const indexPath = `${indexRoute}?t=${token}`;
  assert.equal((await call(indexRoute)).status, 403);
  assert.equal((await call(`${indexRoute}?t=bad`)).status, 403);
  assert.equal((await rawRequest({ host, port, path: indexPath, headers: { Host: "example.test" } })).status, 403);
  const malformed = await call(`/api/board-art/${"a".repeat(64)}/../manifest.json?t=${token}`);
  assert.equal(malformed.status, 404);
  assert.equal(malformed.headers["content-type"], "text/plain; charset=utf-8");
  const unsupported = await call(indexPath, "POST");
  assert.equal(unsupported.status, 405);
  assert.equal(unsupported.headers.allow, "GET");
  assert.equal(unsupported.headers["content-type"], "text/plain; charset=utf-8");
  assert.equal(home.counts.index, 0, "rejected targets do not contact Home");
  const indexResponse = await call(indexPath);
  assert.equal(indexResponse.status, 200);
  const upstreamAssets = home.counts.assets;
  assert.equal(indexResponse.headers["cache-control"], "no-store");
  assert.equal(indexResponse.headers["x-content-type-options"], "nosniff");
  assert.deepEqual(JSON.parse(indexResponse.body.toString()), pack.index);
  for (const path of ["manifest.json", "background.png", "a/0.png"]) {
    const asset = pack.assets.get(path);
    assert.ok(asset);
    const response = await call(`/api/board-art/${pack.index.revision}/${path}?t=${token}`);
    assert.equal(response.status, 200, path);
    assert.ok(response.body.equals(asset), path);
    assert.equal(response.headers["x-content-type-options"], "nosniff");
  }
  assert.equal(home.counts.assets, upstreamAssets, "verified local asset reads do not fetch assets from Home");
  const wrongHomeRevision = await rawRequest({
    host,
    port: Number(new URL(home.url).port),
    path: `/v1/board/${"0".repeat(64)}/manifest.json`,
  });
  assert.equal(wrongHomeRevision.status, 404);
});
