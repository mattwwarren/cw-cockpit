// Operator criteria: a pre-open identity rejection keeps the board-opened pane recoverable; a
// keyboard or touch reattach checks the same immutable full identity before any bridge starts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { assertAccessible } from "./axe.mjs";
import { navigationAgents, navigationCwResponse } from "./board-navigation-kit.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

async function makeTransportProxy() {
  const server = createServer();
  const sockets = new Set();
  const bridges = new Set();
  const connections = [];
  const webSockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    webSockets.handleUpgrade(request, socket, head, (client) => {
      const url = new URL(request.url ?? "/", "http://proxy");
      const targetHost = url.searchParams.get("__target");
      url.searchParams.delete("__target");
      if (!targetHost) return client.terminate();
      const target = new URL(`ws://127.0.0.1${url.pathname}${url.search}`);
      target.port = targetHost.split(":").at(-1) ?? "";
      const upstream = new WebSocket(target, {
        headers: { host: targetHost, origin: request.headers.origin ?? "" },
      });
      const link = { client, upstream, preserveUpstream: false, bytesAfterDrop: 0 };
      sockets.add(link);
      bridges.add(upstream);
      connections.push(link);
      client.on("message", (data, binary) => {
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary });
      });
      upstream.on("message", (data, binary) => {
        if (client.readyState === WebSocket.OPEN) client.send(data, { binary });
        else if (link.preserveUpstream)
          link.bytesAfterDrop += Array.isArray(data)
            ? data.reduce((sum, part) => sum + part.byteLength, 0)
            : data.byteLength;
      });
      client.on("close", () => {
        if (!link.preserveUpstream) upstream.close();
      });
      upstream.on("close", () => {
        if (client.readyState !== WebSocket.CLOSED) client.close();
        sockets.delete(link);
        bridges.delete(upstream);
      });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("transport proxy did not bind a TCP port");
  return {
    port: address.port,
    dropFirst() {
      const link = [...sockets][0];
      if (!link) throw new Error("no proxied websocket to drop");
      link.preserveUpstream = true;
      link.client.terminate();
      return link;
    },
    connectionUrls() {
      return connections.map((link) => link.upstream.url);
    },
    async close() {
      for (const upstream of bridges) upstream.terminate();
      for (const link of sockets) link.client.terminate();
      webSockets.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("board pane recovers from pre-open identity rejection using its original UUID", async () => {
  const root = mkdtempSync(join(tmpdir(), "board-connection-"));
  const agentsFile = join(root, "agents.json");
  const attachLog = join(root, "attach.log");
  const bridgeLog = join(root, "bridge.log");
  const python = execFileSync("which", ["python3"], { encoding: "utf8" }).trim();
  writeFileSync(
    agentsFile,
    JSON.stringify([{ ...navigationAgents("11111111")[0], sessionId: "33333333-3333-4333-8333-333333333333" }]),
  );
  const claude = `#!/bin/sh
if [ "$1" = "agents" ]; then cat "$AGENT_FIXTURE_FILE"; exit 0; fi
if [ "$1" = "attach" ]; then printf '%s\\n' "$*" >> "$ATTACH_LOG_FILE"; exec sleep 30; fi
exit 2
`;
  const pythonStub = `#!/bin/sh
case "$2" in *pty_bridge.py) printf 'bridge\\n' >> '${bridgeLog}' ;; esac
exec '${python}' "$@"
`;
  const c = await launchCockpit({
    stubs: { claude, python3: pythonStub },
    env: { AGENT_FIXTURE_FILE: agentsFile, ATTACH_LOG_FILE: attachLog },
  });
  await c.page.route("**/api/cw*", (route) =>
    route.fulfill({ json: navigationCwResponse({ parentSurface: "11111111" }) }),
  );
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: navigationAgents("11111111") }));
  try {
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    await c.page.getByRole("button", { name: /alpha.*Ticket 67/ }).click();
    const details = c.page.locator(".board-details").filter({ has: c.page.getByText("Sessions", { exact: true }) });
    await details.getByRole("button", { name: /Open orchestrator: Orchestrator Alpha/ }).click();
    const banner = c.page.locator(".pane .banner");
    await banner.filter({ hasText: "Could not connect to this Claude session" }).waitFor();
    assert.equal(
      await banner.evaluate((el) => el === document.activeElement),
      true,
      "recovery takes keyboard focus from the live pane",
    );
    assert.equal(existsSync(bridgeLog), false, "rejected identity starts no PTY bridge");
    assert.equal(existsSync(attachLog), false, "rejected identity does not run Claude attach");
    await assertAccessible(c.page, "board-identity-recovery-banner");
    await c.shot("board-identity-recovery-banner");

    writeFileSync(agentsFile, JSON.stringify(navigationAgents("11111111")));
    await banner.click();
    await until("identity-bound pane reconnects", async () =>
      c.page.evaluate(async () => {
        const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
        const { state } = await import(new URL("core/state.js", base).href);
        return state.panes.get("11111111")?.ws?.readyState === WebSocket.OPEN;
      }),
    );
    await until("the bridge to log its start", () => existsSync(bridgeLog) && readFileSync(bridgeLog, "utf8") !== "");
    assert.equal(
      readFileSync(bridgeLog, "utf8").trim(),
      "bridge",
      "the bridge starts only after the fresh matching observation",
    );
    await until("Claude attach receives only the verified short reference", () => existsSync(attachLog));
    assert.equal(readFileSync(attachLog, "utf8").trim(), "attach 11111111");
  } finally {
    await c.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test("an abandoned held identity guard starts no bridge or attach process", async () => {
  const root = mkdtempSync(join(tmpdir(), "board-guard-abort-"));
  const agentsFile = join(root, "agents.json");
  const gateFile = join(root, "hold-agents");
  const startedFile = join(root, "agents-started");
  const finishedFile = join(root, "agents-finished");
  const releaseFile = join(root, "release-agents");
  const bridgeLog = join(root, "bridge.log");
  const attachLog = join(root, "attach.log");
  const python = execFileSync("which", ["python3"], { encoding: "utf8" }).trim();
  writeFileSync(agentsFile, JSON.stringify(navigationAgents("11111111")));
  writeFileSync(gateFile, "hold");
  const claude = `#!/bin/sh
if [ "$1" = "agents" ]; then
  if [ -f "$AGENT_GATE_FILE" ]; then
    : > "$AGENT_STARTED_FILE"
    while [ ! -f "$AGENT_RELEASE_FILE" ]; do sleep 0.02; done
    : > "$AGENT_FINISHED_FILE"
  fi
  cat "$AGENT_FIXTURE_FILE"
  exit 0
fi
if [ "$1" = "attach" ]; then printf '%s\\n' "$*" >> "$ATTACH_LOG_FILE"; exec sleep 30; fi
exit 2
`;
  const pythonStub = `#!/bin/sh
case "$2" in *pty_bridge.py) printf 'bridge\\n' >> '${bridgeLog}' ;; esac
exec '${python}' "$@"
`;
  const c = await launchCockpit({
    stubs: { claude, python3: pythonStub },
    env: {
      AGENT_FIXTURE_FILE: agentsFile,
      AGENT_GATE_FILE: gateFile,
      AGENT_STARTED_FILE: startedFile,
      AGENT_FINISHED_FILE: finishedFile,
      AGENT_RELEASE_FILE: releaseFile,
      ATTACH_LOG_FILE: attachLog,
    },
  });
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: navigationAgents("11111111") }));
  try {
    await c.page.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { ptyUrl } = await import(new URL("core/api.js", base).href);
      const socket = new WebSocket(
        ptyUrl({
          kind: "claude",
          sid: "11111111",
          expectedSessionId: "11111111-1111-4111-8111-111111111111",
          term: { rows: 24, cols: 80 },
        }),
      );
      Reflect.set(window, "__guardSocket", socket);
    });
    await until("identity observation reaches its hold gate", () => existsSync(startedFile));
    await c.page.evaluate(() => Reflect.get(window, "__guardSocket").close());
    await c.page.evaluate(async () => {
      const socket = Reflect.get(window, "__guardSocket");
      if (socket.readyState === WebSocket.CLOSED) return;
      await new Promise((resolve) => socket.addEventListener("close", resolve, { once: true }));
    });
    writeFileSync(releaseFile, "continue");
    await until("held agents query finishes", () => existsSync(finishedFile));
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(existsSync(bridgeLog), false, "the abandoned guard never starts the Python bridge");
    assert.equal(existsSync(attachLog), false, "the abandoned guard never invokes Claude attach");
  } finally {
    writeFileSync(releaseFile, "continue");
    await c.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a reported Claude child exit removes the pane and clears its manual shortcut", async () => {
  const root = mkdtempSync(join(tmpdir(), "board-child-exit-"));
  const agentsFile = join(root, "agents.json");
  const attachStarted = join(root, "attach-started");
  const releaseFile = join(root, "release-attach");
  const agents = [{ ...navigationAgents("11111111")[0], name: "Claude Worker" }];
  writeFileSync(agentsFile, JSON.stringify(agents));
  const claude = `#!/bin/sh
if [ "$1" = "agents" ]; then cat "$AGENT_FIXTURE_FILE"; exit 0; fi
if [ "$1" = "attach" ]; then
  : > "$ATTACH_STARTED_FILE"
  while [ ! -f "$ATTACH_RELEASE_FILE" ]; do sleep 0.02; done
  exit 0
fi
exit 2
`;
  const c = await launchCockpit({
    stubs: { claude },
    env: { AGENT_FIXTURE_FILE: agentsFile, ATTACH_STARTED_FILE: attachStarted, ATTACH_RELEASE_FILE: releaseFile },
  });
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: navigationCwResponse() }));
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agents }));
  try {
    await c.page.locator("#cockpit > summary").click();
    await c.page.locator("#list .row[data-attach='11111111']").click();
    await until("Claude work pane connects before its child is released", async () =>
      c.page.evaluate(async () => {
        const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
        const { state } = await import(new URL("core/state.js", base).href);
        return state.panes.get("11111111")?.ws?.readyState === WebSocket.OPEN;
      }),
    );
    await until("stub attach reaches its exit gate", () => existsSync(attachStarted));
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    const row = c.page.getByRole("button", { name: /alpha.*Ticket 67/ });
    await row.click();
    const details = c.page.locator(".board-details").filter({ has: c.page.getByText("Sessions", { exact: true }) });
    const link = details.getByRole("button", { name: "Link orchestrator", exact: true });
    await link.focus();
    await c.page.keyboard.press("Enter");
    await c.page
      .locator("#menu")
      .getByRole("menuitem", { name: /Claude Worker/ })
      .click();
    await c.page.keyboard.press("Control+Shift+O");
    await details.getByText(/Linked by you: Claude Worker/).waitFor();
    writeFileSync(releaseFile, "exit");
    await until("reported ordinary exit removes the Claude pane", async () =>
      c.page.evaluate(async () => {
        const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
        const { state } = await import(new URL("core/state.js", base).href);
        return !state.panes.has("11111111");
      }),
    );
    await details.getByText(/Linked by you: Claude Worker/).waitFor({ state: "detached" });
    assert.equal(
      await row.getAttribute("aria-expanded"),
      "true",
      "the board keeps the selected ticket after child exit",
    );
    assert.equal(await c.page.locator(".banner:visible").count(), 0, "a removed pane has no reattach banner");
    await assertAccessible(c.page, "board-ordinary-child-exit");
    await c.shot("board-ordinary-child-exit");
  } finally {
    writeFileSync(releaseFile, "exit");
    await c.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a client-side socket drop keeps the child alive and keyboard reattaches the same identity", async () => {
  const root = mkdtempSync(join(tmpdir(), "board-transport-drop-"));
  const agentsFile = join(root, "agents.json");
  const heartbeatFile = join(root, "heartbeat");
  const releaseFile = join(root, "release-attach");
  const agents = [{ ...navigationAgents("11111111")[0], name: "Claude Worker" }];
  writeFileSync(agentsFile, JSON.stringify(agents));
  const claude = `#!/bin/sh
if [ "$1" = "agents" ]; then cat "$AGENT_FIXTURE_FILE"; exit 0; fi
if [ "$1" = "attach" ]; then
  while [ ! -f "$ATTACH_RELEASE_FILE" ]; do printf 'pulse\\n'; printf x >> "$ATTACH_HEARTBEAT_FILE"; sleep 0.05; done
  exit 0
fi
exit 2
`;
  const proxy = await makeTransportProxy();
  const c = await launchCockpit({
    stubs: { claude },
    env: {
      AGENT_FIXTURE_FILE: agentsFile,
      ATTACH_HEARTBEAT_FILE: heartbeatFile,
      ATTACH_RELEASE_FILE: releaseFile,
    },
  });
  await c.page.addInitScript((port) => {
    const Original = window.WebSocket;
    window.WebSocket = new Proxy(Original, {
      construct(Target, args) {
        const url = new URL(String(args[0]));
        if (url.pathname === "/pty") {
          url.searchParams.set("__target", url.host);
          url.host = `127.0.0.1:${port}`;
          args[0] = url.href;
        }
        return Reflect.construct(Target, args);
      },
    });
  }, proxy.port);
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: navigationCwResponse() }));
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agents }));
  try {
    await c.page.reload();
    await c.page.locator("#cockpit > summary").click();
    const railRow = c.page.locator("#list .row[data-attach='11111111']");
    await railRow.click();
    await until("Claude pane is live through the transport proxy", async () =>
      c.page.evaluate(async () => {
        const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
        const { state } = await import(new URL("core/state.js", base).href);
        return state.panes.get("11111111")?.ws?.readyState === WebSocket.OPEN;
      }),
    );
    await until(
      "the Claude child writes its heartbeat",
      () => existsSync(heartbeatFile) && readFileSync(heartbeatFile).length > 0,
    );
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    const row = c.page.getByRole("button", { name: /alpha.*Ticket 67/ });
    await row.click();
    const details = c.page.locator(".board-details").filter({ has: c.page.getByText("Sessions", { exact: true }) });
    const link = details.getByRole("button", { name: "Link orchestrator", exact: true });
    await link.focus();
    await c.page.keyboard.press("Enter");
    await c.page
      .locator("#menu")
      .getByRole("menuitem", { name: /Claude Worker/ })
      .click();
    await c.page.keyboard.press("Control+Shift+O");
    await details.getByText(/Linked by you: Claude Worker/).waitFor();
    await railRow.click();
    const beforeDrop = readFileSync(heartbeatFile).length;
    const proxied = proxy.dropFirst();
    const banner = c.page.locator(".pane .banner").filter({ hasText: "Claude connection closed. Select to reattach." });
    await banner.waitFor();
    assert.equal(
      await banner.evaluate((el) => el === document.activeElement),
      true,
      "the live pane moves keyboard focus to recovery",
    );
    await assertAccessible(c.page, "board-transport-drop-banner");
    await c.shot("board-transport-drop-banner");
    await until(
      "server-side child stays alive and sends more output after the client drop",
      () => readFileSync(heartbeatFile).length > beforeDrop && proxied.bytesAfterDrop > 0,
    );
    const manual = c.page.locator(".board-details button").filter({ hasText: "Open linked pane" });
    assert.equal(await manual.isDisabled(), true, "a disconnected manual shortcut remains labelled but unusable");
    await c.page.keyboard.press("Enter");
    await until("the original full identity reattaches", async () =>
      c.page.evaluate(async () => {
        const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
        const { state } = await import(new URL("core/state.js", base).href);
        return state.panes.get("11111111")?.ws?.readyState === WebSocket.OPEN;
      }),
    );
    await until("reattach uses the original expected identity", () => proxy.connectionUrls().length === 2);
    assert.equal(
      new URL(proxy.connectionUrls()[1]).searchParams.get("expectedSessionId"),
      "11111111-1111-4111-8111-111111111111",
    );
  } finally {
    writeFileSync(releaseFile, "exit");
    await c.close();
    await proxy.close();
    rmSync(root, { recursive: true, force: true });
  }
});
