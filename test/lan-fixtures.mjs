// A cockpit app in this process, with a primary (loopback) listener and a LAN controller whose "network
// interface" is loopback, so LAN tests bind no real address. Not a test file itself.

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { createCockpitApp } from "../cockpit-app.mjs";
import { createLanController } from "../lan-server.mjs";
import { pickPort } from "../ports.mjs";
import { createSessionRecords } from "../session-records.mjs";
import { makeTempHome } from "./e2e/temp-home.mjs";
import { rawRequest } from "./http-fixtures.mjs";

export const HOST = "127.0.0.1";
export const PRIMARY_TOKEN = "primary-token";
/** The `lan` setting that turns LAN access on over the fake interface. */
export const LAN_ON = { enabled: true, interface: { name: "lan0", address: HOST } };

/** What os.networkInterfaces() answers, as an object a test may change. @returns {Record<string, any[]>} */
export const fakeInterfaces = (address = HOST) => ({ lan0: [{ address, family: "IPv4", internal: false }] });

/** @param {string} host @param {number} port @param {Partial<import("../http-guards.mjs").ListenerPolicy>} [over] */
export const loopbackPolicy = (host, port, over = {}) => ({
  allowedHosts: new Set([`${host}:${port}`, `localhost:${port}`]),
  allowedOrigins: new Set([`http://${host}:${port}`]),
  token: PRIMARY_TOKEN,
  shellAccess: true,
  claudeAttach: true,
  mayManageLan: true,
  ...over,
});

/**
 * Whether anything accepts a connection on the port. A new TCP connection each time: an HTTP request
 * could reuse the global agent's kept-alive socket, which the listener destroys when it closes.
 * @param {number} port @returns {Promise<boolean>}
 */
export const listening = (port) =>
  new Promise((resolve, reject) => {
    const socket = connect({ host: HOST, port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", (/** @type {NodeJS.ErrnoException} */ err) => {
      if (err.code === "ECONNREFUSED") resolve(false);
      else reject(err);
    });
  });

/**
 * @param {import("node:test").TestContext} t
 * @param {{ lan?: unknown, interfaces?: Record<string, any[]>, shellAccess?: boolean, revalidateMs?: number,
 *   preferredPort?: number, rewrite?: typeof import("../config-editor.mjs").rewriteConfigText,
 *   listAgents?: () => Promise<unknown>, onClose?: () => unknown }} [opts]
 *   `shellAccess`: the LAN listener's; `onClose` runs before a LAN listener closes, which waits for it
 */
export async function lanApp(t, opts = {}) {
  const home = makeTempHome({});
  t.after(() => rmSync(home.dir, { recursive: true, force: true }));
  const readConfig = () => JSON.parse(readFileSync(home.config, "utf8"));
  const writeConfig = (/** @type {Record<string, unknown>} */ config) =>
    writeFileSync(home.config, JSON.stringify(config));
  if (opts.lan !== undefined) writeConfig({ ...readConfig(), lan: opts.lan });

  const interfaces = opts.interfaces ?? fakeInterfaces();
  /** @type {{ kind: string, id: string, ws: import("ws").WebSocket }[]} */
  const attached = [];
  const app = createCockpitApp({
    appDir: new URL("..", import.meta.url).pathname,
    configPath: home.config,
    serverConfigPath: home.servers,
    tmuxSocket: `cockpit-lan-${process.pid}`,
    sessions: { records: createSessionRecords({ file: null }), claudeSessions: null },
    recording: false,
    artServerUrl: undefined,
    feed: /** @type {any} */ ({ get: async () => ({}), getRail: async () => ({}) }),
    listAgents: opts.listAgents ?? (async () => []),
    attach: (ws, kind, id) => void attached.push({ kind, id, ws }),
    interfaces: () => interfaces,
  });
  const port = await pickPort(0);
  const primary = await app.listen(loopbackPolicy(HOST, port), port, HOST);
  t.after(() => primary.close());

  /** @type {import("../lan-server.mjs").Listen} */
  const listen = async (policy, lanPort, address) => {
    const listener = await app.listen(policy, lanPort, address);
    return {
      close: async () => {
        await opts.onClose?.();
        await listener.close();
      },
    };
  };
  const lan = createLanController({
    configPath: home.config,
    listen,
    preferredPort: opts.preferredPort ?? 0,
    shellAccess: opts.shellAccess ?? false,
    interfaces: () => interfaces,
    ...(opts.revalidateMs ? { revalidateMs: opts.revalidateMs } : {}),
    ...(opts.rewrite ? { rewrite: opts.rewrite } : {}),
  });
  t.after(() => lan.stop());
  app.useLan(lan);

  /**
   * One API call to a listener, with its token and Origin. A body makes it a POST.
   * @param {{ port: number, token: string }} to @param {string} path @param {unknown} [body]
   */
  const call = async (to, path, body) => {
    const post = body === undefined ? {} : { method: "POST", body: JSON.stringify(body) };
    const headers = { origin: `http://${HOST}:${to.port}`, "content-type": "application/json" };
    const answer = await rawRequest({ host: HOST, port: to.port, path: `${path}?t=${to.token}`, headers, ...post });
    return { status: answer.status, body: JSON.parse(answer.body.toString()) };
  };
  /** The running LAN listener's port and token. */
  const lanTarget = () => {
    const url = new URL(lan.url() ?? "");
    return { port: Number(url.port), token: url.searchParams.get("t") ?? "" };
  };
  /** The body of a save that changes `lan` to `value` (null removes it), as the editor would send it. */
  const saveBody = (/** @type {unknown} */ value, /** @type {Record<string, unknown>} */ extra = {}) => {
    const { lan: lanBase = null, ...rest } = readConfig();
    return { text: JSON.stringify({ ...rest, ...(value ? { lan: value } : {}), ...extra }), lanBase };
  };
  return {
    app,
    home,
    lan,
    interfaces,
    attached,
    primary: { port, token: PRIMARY_TOKEN },
    lanTarget,
    call,
    saveBody,
    readConfig,
    writeConfig,
  };
}
