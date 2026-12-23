// One listener under its policy: what it refuses, whose token it serves, and that closing it leaves
// nobody connected.
import assert from "node:assert/strict";
import { connect } from "node:net";
import { test } from "node:test";
import { bindPolicy, policyOf } from "../http-guards.mjs";
import { lanPolicy } from "../lan-server.mjs";
import { pickPort } from "../ports.mjs";
import { PTY_IDENTITY_QUERY_KEY } from "../public/lib/claude-agent.js";
import { rawRequest, rawUpgrade } from "./http-fixtures.mjs";
import { HOST, lanApp, listening, loopbackPolicy, PRIMARY_TOKEN } from "./lan-fixtures.mjs";

const TOKEN = "lan-token";
const CLAUDE_ID = "0123abcd";
const FULL_ID = "0123abcd-0000-4000-8000-000000000001";

/**
 * The app served once more, under `policy(port)` (the LAN policy unless given).
 * @param {import("node:test").TestContext} t
 * @param {{ policy?: (port: number) => import("../http-guards.mjs").ListenerPolicy, listAgents?: () => Promise<unknown> }} [opts]
 */
async function served(t, { policy, ...opts } = {}) {
  const a = await lanApp(t, opts);
  const port = await pickPort(0);
  const own = policy?.(port) ?? lanPolicy({ address: HOST, port, token: TOKEN, shellAccess: false });
  const listener = await a.app.listen(own, port, HOST);
  t.after(() => listener.close());
  const origin = { Origin: `http://${HOST}:${port}` };
  const get = (/** @type {string} */ path, headers = {}) => rawRequest({ host: HOST, port, path, headers });
  const upgrade = (/** @type {string} */ query, headers = {}) =>
    rawUpgrade(port, `/pty?${query}&t=${own.token}`, { ...origin, ...headers });
  return { ...a, port, listener, get, upgrade, origin };
}

test("a request that reached no listener has no policy to answer by", () => {
  const req = /** @type {any} */ ({});
  assert.throws(() => policyOf(req), /no listener policy/);
  const policy = loopbackPolicy(HOST, 1);
  bindPolicy(req, policy);
  assert.equal(policyOf(req), policy);
});

test("the LAN listener answers only its own address with its own token", async (t) => {
  const { get, port } = await served(t);
  assert.equal((await get(`/?t=${TOKEN}`)).status, 200);
  assert.equal((await get(`/?t=${TOKEN}`, { host: `localhost:${port}` })).status, 403);
  assert.equal((await get(`/m/${TOKEN}/app.js`, { host: `localhost:${port}` })).status, 403);
  assert.equal((await get(`/?t=${PRIMARY_TOKEN}`)).status, 403);
  assert.equal((await get(`/m/${PRIMARY_TOKEN}/app.js`)).status, 403);
  assert.equal((await get(`/m/${TOKEN}/app.js`)).status, 200);
});

test("each page carries only the token of the listener that served it", async (t) => {
  const { get, primary } = await served(t);
  const lanPage = (await get(`/?t=${TOKEN}`)).body.toString();
  assert.ok(lanPage.includes(`/m/${TOKEN}/app.js`));
  assert.ok(!lanPage.includes(PRIMARY_TOKEN));
  const own = await rawRequest({ host: HOST, port: primary.port, path: `/?t=${PRIMARY_TOKEN}` });
  assert.ok(own.body.toString().includes(`/m/${PRIMARY_TOKEN}/app.js`));
  assert.ok(!own.body.toString().includes(TOKEN));
});

test("a POST or an upgrade from another Origin is refused, the primary listener's included", async (t) => {
  const { port, upgrade, primary, attached } = await served(t);
  for (const origin of ["http://evil.example", `http://localhost:${port}`, `http://${HOST}:${primary.port}`]) {
    assert.match(await upgrade(`kind=claude&id=${CLAUDE_ID}`, { Origin: origin }).head, /403/, origin);
    const post = await rawRequest({
      host: HOST,
      port,
      path: `/api/board-art/demand?t=${TOKEN}`,
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ lease: "00000000-0000-4000-8000-000000000001", visible: false }),
    });
    assert.equal(post.status, 403, origin);
  }
  assert.equal(attached.length, 0);
});

test("attaching to Claude follows the policy; a terminal needs shell access", async (t) => {
  const on = await served(t);
  assert.match(await on.upgrade(`kind=claude&id=${CLAUDE_ID}`).head, /101/);
  assert.deepEqual(
    on.attached.map(({ kind, id }) => [kind, id]),
    [["claude", CLAUDE_ID]],
  );
  assert.match(await on.upgrade("kind=tmux&id=cockpit-a-0000").head, /403/);

  const off = await served(t, { policy: (port) => loopbackPolicy(HOST, port, { claudeAttach: false }) });
  assert.match(await off.upgrade(`kind=claude&id=${CLAUDE_ID}`).head, /403/);
  assert.equal(off.attached.length, 0);
  assert.match(await off.upgrade("kind=tmux&id=cockpit-a-0000").head, /101/, "shell access is its own flag");
});

test("close() drops an open WebSocket, an idle connection and an upgrade still being verified", async (t) => {
  let asked = () => {};
  const verifying = new Promise((resolve) => {
    asked = () => resolve(undefined);
  });
  /** @type {(agents: unknown) => void} */
  let answer = () => {};
  const { port, listener, upgrade, attached } = await served(t, {
    listAgents: () => {
      asked();
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
  });
  const open = upgrade(`kind=claude&id=${CLAUDE_ID}`);
  assert.match(await open.head, /101/);
  const idle = connect({ host: HOST, port });
  idle.on("error", () => {});
  await new Promise((resolve) => idle.once("connect", resolve));
  const parked = upgrade(`kind=claude&id=${CLAUDE_ID}&${PTY_IDENTITY_QUERY_KEY}=${FULL_ID}`);
  await verifying;

  const ended = [open.closed, parked.closed, new Promise((resolve) => idle.once("close", resolve))];
  await listener.close();
  await Promise.all(ended);
  assert.equal(await parked.head, "", "the parked upgrade was never answered");
  assert.equal(await listening(port), false);
  // The verification ends after the close: it must not hand the dead socket to a session.
  answer([{ id: CLAUDE_ID, sessionId: FULL_ID, kind: "background", status: "busy" }]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(attached.length, 1);
});

test("a taken port rejects the listen and leaves the app running", async (t) => {
  const a = await lanApp(t);
  await assert.rejects(a.app.listen(loopbackPolicy(HOST, a.primary.port), a.primary.port, HOST), /EADDRINUSE/);
  assert.equal((await a.call(a.primary, "/api/launchers")).status, 200);
});

test("a connection reset while its upgrade is being verified does not take the server down", async (t) => {
  let asked = () => {};
  const verifying = new Promise((resolve) => {
    asked = () => resolve(undefined);
  });
  /** @type {(agents: unknown) => void} */
  let answer = () => {};
  const { get, upgrade } = await served(t, {
    listAgents: () => {
      asked();
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
  });
  const parked = upgrade(`kind=claude&id=${CLAUDE_ID}&${PTY_IDENTITY_QUERY_KEY}=${FULL_ID}`);
  await verifying;
  parked.socket.resetAndDestroy();
  await new Promise((resolve) => setTimeout(resolve, 20));
  answer([]); // refused: the answer is written to a connection that is gone
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await get(`/?t=${TOKEN}`)).status, 200);
});
