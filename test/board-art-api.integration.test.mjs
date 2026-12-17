import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { createBoardArtCache } from "../board-art-cache.mjs";
import { liveIdentity } from "../board-art-live.mjs";
import { createLiveCache, requestFingerprint } from "../board-art-live-cache.mjs";
import { pickPort } from "../ports.mjs";
import { makeLiveFamily, makePack, startHomeFixture } from "./board-art-fixtures.mjs";
import { killProcess, tailOf } from "./e2e/display.mjs";
import { until } from "./e2e/flows.mjs";
import { makeTempHome } from "./e2e/temp-home.mjs";
import { rawRequest } from "./http-fixtures.mjs";

const host = "127.0.0.1";
const token = "art-api-test-token";
const lease = "28b3d262-b644-46e3-9aa7-e51a8d282ceb";
const otherLease = "a8aeaa51-5f17-4e21-b34e-c6994b53bad1";
const query = `?t=${token}`;
const demandPath = `/api/board-art/demand${query}`;

function fixture(t) {
  const cockpit = makeTempHome({ cwFixtures: true });
  t.after(() => rmSync(cockpit.dir, { recursive: true, force: true }));
  return cockpit;
}

async function startCockpit(t, cockpit, artUrl) {
  const port = await pickPort(0);
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(COCKPIT_|NODE_OPTIONS$|TMUX(?:_PANE)?$)/.test(key)),
  );
  const server = spawn(process.execPath, ["server.mjs"], {
    env: {
      ...inherited,
      PORT: String(port),
      COCKPIT_HOST: host,
      COCKPIT_TOKEN: token,
      COCKPIT_ART_URL: artUrl,
      COCKPIT_CONFIG: cockpit.config,
      COCKPIT_SERVER_CONFIG: cockpit.servers,
      COCKPIT_TMUX_SOCKET: `cockpit-art-api-${port}`,
      TMUX_TMPDIR: cockpit.tmuxDir,
      COCKPIT_SESSION_RECORDS: cockpit.sessionRecords,
      COCKPIT_CLAUDE_SESSIONS: cockpit.claudeSessions,
      COCKPIT_CW_INTERVAL_S: "5",
      XDG_CACHE_HOME: join(cockpit.dir, "cache"),
      PATH: `${cockpit.stubs}${delimiter}${process.env.PATH ?? ""}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stop = () => (server.pid ? killProcess(server) : Promise.resolve());
  t.after(stop);
  const output = tailOf(server);
  let spawnError;
  server.once("error", (error) => {
    spawnError = error;
  });
  await until("the isolated Cockpit server to listen", () => {
    if (spawnError) throw spawnError;
    if (server.exitCode !== null || server.signalCode !== null)
      throw new Error(`Cockpit exited before listening
${output().replaceAll(token, "[redacted]")}`);
    return output().includes("cw-cockpit listening:");
  });
  const call = (path, method = "GET") => rawRequest({ host, port, path, method });
  const post = (body, { path = demandPath, headers = {} } = {}) => {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host,
          port,
          path,
          method: "POST",
          timeout: 3000,
          headers: {
            Origin: `http://${host}:${port}`,
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
            ...headers,
          },
        },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("error", reject);
          res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
        },
      );
      req.on("timeout", () => req.destroy(new Error("demand POST timed out")));
      req.on("error", reject);
      req.end(body);
    });
  };
  const renew = async (visible = true, id = lease) => {
    const response = await post(JSON.stringify({ lease: id, visible }));
    assert.equal(response.status, 200);
    return JSON.parse(response.body.toString()).ready;
  };
  const readBoard = async () => {
    const response = await call(`/api/cw${query}&wait=1`);
    assert.equal(response.status, 200);
    return JSON.parse(response.body.toString()).board;
  };
  return { call, renew, post, port, stop, output, readBoard };
}

test("board art HTTP adapter validates routes and returns verified pack bytes", async (t) => {
  const pack = makePack();
  const home = await startHomeFixture({ pack });
  t.after(() => home.close());
  const { call, port } = await startCockpit(t, fixture(t), home.url);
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

const familyPath = (alias, file = "0.png") => `/api/board-art/family/${alias}/${file}${query}`;

test("disabled demand and terminal traffic leave the cache untouched", async (t) => {
  const cockpit = fixture(t);
  const app = await startCockpit(t, cockpit, "http://127.0.0.1/invalid-path");
  const baseline = app.output();
  assert.equal((await app.call(`/api/agents${query}`)).status, 502);
  assert.equal((await app.readBoard()).roster.state, "paired");
  assert.deepEqual(await app.renew(), []);
  assert.equal((await app.call(familyPath("a".repeat(16)))).status, 404);
  assert.equal(existsSync(join(cockpit.dir, "cache")), false);
  assert.equal(app.output(), baseline);
});

test("live demand is prompt and silent, and verified families survive restart offline", async (t) => {
  const cockpit = fixture(t);
  let failedAlias;
  const home = await startHomeFixture({ holdMint: true, mintStatus: (alias) => (alias === failedAlias ? 503 : 202) });
  t.after(() => home.close());
  const app = await startCockpit(t, cockpit, home.url);
  const baseline = app.output();
  assert.equal((await app.call(`/api/agents${query}`)).status, 502);
  assert.deepEqual(await app.renew(), []);
  assert.deepEqual(home.liveRequests, []);
  assert.deepEqual(home.counts, { index: 0, assets: 0 });
  const board = await app.readBoard();
  assert.equal(board.roster.state, "paired");
  const candidates = board.clients
    .flatMap(({ tickets }) => tickets)
    .sort((a, b) => (a.client < b.client ? -1 : a.client > b.client ? 1 : a.ticketId < b.ticketId ? -1 : 1));
  assert.ok(candidates.length >= 2);
  failedAlias = liveIdentity(candidates[0].client, candidates[0].ticketId).alias;
  const alias = liveIdentity(candidates[1].client, candidates[1].ticketId).alias;

  const body = JSON.stringify({ lease, visible: true });
  assert.equal((await app.call(demandPath)).status, 405);
  /** @type {Array<[string, NonNullable<Parameters<typeof app.post>[1]>, number]>} */
  const rejections = [
    [body, { path: "/api/board-art/demand?t=wrong" }, 403],
    [body, { headers: { Host: "example.test" } }, 403],
    [body, { path: `/api/board-art/demand${query}&extra=data` }, 404],
    [body, { path: `/api/board-art/demand${query}&t=${token}` }, 404],
    [body, { path: `/api/board-art/demand${query}#fragment` }, 404],
    [body, { path: `/api/board-art/family/../demand${query}` }, 404],
    [body, { path: `/api/board-art/%64emand${query}` }, 404],
    [body, { headers: { Origin: "https://example.test" } }, 403],
    [body, { headers: { Origin: `http://localhost:${app.port}` } }, 403],
    [body, { headers: { "Content-Type": "text/plain" } }, 415],
    [body, { headers: { "Content-Type": "application/json-invalid" } }, 415],
    ["{broken", {}, 400],
    [JSON.stringify({ lease: lease.toUpperCase(), visible: true }), {}, 400],
    [JSON.stringify({ lease, visible: 1 }), {}, 400],
    [JSON.stringify({ lease, visible: true, client: "untrusted" }), {}, 400],
    [body + " ".repeat(256), {}, 413],
  ];
  for (const [payload, options, expected] of rejections)
    assert.equal((await app.post(payload, options)).status, expected);
  assert.deepEqual(await app.renew(), []);
  await until("both held mint requests", () => home.liveRequests.some((path) => path.startsWith(`/mint/${alias}?`)));
  assert.deepEqual(await app.renew(), []);
  const fromHome = home.liveRequests.length;
  assert.equal((await app.call(familyPath(alias))).status, 404);
  assert.equal(home.liveRequests.length, fromHome);
  home.releaseMint();
  await until("verified live family", async () => (await app.renew()).some((entry) => entry.alias === alias));
  const beforeRead = home.liveRequests.length;
  for (const [file, bytes] of makeLiveFamily()) {
    const result = await app.call(familyPath(alias, file));
    assert.equal(result.status, 200);
    assert.equal(result.headers["cache-control"], "no-store");
    assert.equal(result.headers["x-content-type-options"], "nosniff");
    assert.equal(
      result.headers["content-type"],
      file.endsWith(".json") ? "application/json; charset=utf-8" : "image/png",
    );
    assert.deepEqual(result.body, bytes);
  }
  assert.equal((await app.call(familyPath(alias, "4.png"))).status, 404);
  assert.equal((await app.call(familyPath(alias), "POST")).status, 405);
  assert.equal((await app.call(familyPath(alias).replace(token, "wrong"))).status, 403);
  assert.equal(
    home.liveRequests.slice(beforeRead).some((path) => path.includes(alias)),
    false,
  );
  assert.deepEqual(await app.renew(false), []);
  assert.equal((await app.call(familyPath(alias))).status, 404);
  assert.equal(app.output(), baseline);
  await app.stop();
  await home.close();

  const restarted = await startCockpit(t, cockpit, home.url);
  assert.equal((await restarted.readBoard()).roster.state, "paired");
  assert.equal((await restarted.call(familyPath(alias))).status, 404);
  await until("offline verified live family", async () =>
    (await restarted.renew(true, otherLease)).some((entry) => entry.alias === alias),
  );
  assert.deepEqual((await restarted.call(familyPath(alias))).body, makeLiveFamily().get("0.png"));
  await restarted.stop();
});

test("a seeded alias conflict survives roster departure, return and restart", async (t) => {
  const cockpit = fixture(t);
  const home = await startHomeFixture();
  t.after(() => home.close());
  const stub = join(cockpit.stubs, "cw");
  const departed = join(cockpit.dir, "roster-departed");
  renameSync(stub, `${stub}.original`);
  writeFileSync(
    stub,
    `#!/bin/sh
if [ -f "${departed}" ]; then
  case "$*" in 'dev-queue tasks --json'|'queue peek --json') echo '[]'; exit 0;; esac
fi
exec "${stub}.original" "$@"
`,
    { mode: 0o755 },
  );
  const app = await startCockpit(t, cockpit, home.url);
  const board = await app.readBoard();
  const tickets = board.clients.flatMap(({ tickets }) => tickets);
  const { disk } = createBoardArtCache({ artUrl: home.url, cacheBase: join(cockpit.dir, "cache") });
  assert.ok(disk);
  const store = createLiveCache(disk);
  const family = makeLiveFamily();
  const fingerprint = requestFingerprint("different", "tuple");
  for (const { client, ticketId } of tickets) {
    const { alias } = liveIdentity(client, ticketId);
    assert.equal(
      await store.publish(
        { alias, fingerprint },
        family,
        () => true,
        () => new Set(),
      ),
      true,
    );
  }
  const { alias } = liveIdentity(tickets[0].client, tickets[0].ticketId);
  const index = join(disk.root, "live-index.json");
  const before = readFileSync(index);
  const check = async (server, id = lease) => {
    assert.deepEqual(await server.renew(true, id), []);
    assert.deepEqual(await server.renew(true, id), []);
    assert.equal((await server.call(familyPath(alias))).status, 404);
    assert.deepEqual(home.liveRequests, []);
    assert.deepEqual(readFileSync(index), before);
  };
  await check(app);
  writeFileSync(departed, "");
  await until(
    "roster departure",
    async () => (await app.readBoard()).clients.every(({ tickets }) => !tickets.length),
    8000,
  );
  await check(app);
  rmSync(departed);
  await until("roster return", async () => (await app.readBoard()).clients.some(({ tickets }) => tickets.length), 8000);
  await check(app);
  assert.equal((await app.call(`/api/board-art/index.json${query}`)).status, 200);
  await app.stop();
  const restarted = await startCockpit(t, cockpit, home.url);
  assert.ok((await restarted.readBoard()).clients.some(({ tickets }) => tickets.length));
  await check(restarted, otherLease);
  await restarted.stop();
});
