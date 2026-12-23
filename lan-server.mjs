// LAN access: the desktop app's second listener, on the network interface the `lan` setting names. Only
// main.mjs starts it (server.mjs, startLanAccess). It serves while the setting is on and that interface
// still has that address; whatever stops it, it stays off until the setting is saved again or the app
// restarts. Its token is made at each start and kept in memory only.

import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import { rewriteConfigText } from "./config-editor.mjs";
import { errMessage, isJsonObject } from "./errors.mjs";
import { liveAddressProblem, readLan } from "./lan-settings.mjs";
import { pickPort } from "./ports.mjs";
import { lanProblems } from "./public/lib/lan.js";

/** @typedef {import("./http-guards.mjs").ListenerPolicy} ListenerPolicy */
/** @typedef {(policy: ListenerPolicy, port: number, address: string) => Promise<{ close: () => Promise<void> }>} Listen */
/** @typedef {{ state: "off" | "on" | "failed", interface?: string, address?: string, port?: number, error?: string }} LanStatus */
/** @typedef {ReturnType<typeof createLanController>} LanController */

/**
 * The LAN listener's policy: its one address and nothing else, not even localhost.
 * @param {{ address: string, port: number, token: string, shellAccess: boolean }} at
 * @returns {ListenerPolicy}
 */
export const lanPolicy = ({ address, port, token, shellAccess }) => ({
  allowedHosts: new Set([`${address}:${port}`]),
  allowedOrigins: new Set([`http://${address}:${port}`]),
  token,
  shellAccess,
  claudeAttach: true,
  mayManageLan: false,
});

/** @param {Record<string, unknown>} config  @returns {Record<string, unknown> | null} null when it is off already */
const withLanOff = (config) =>
  isJsonObject(config.lan) && config.lan.enabled === true
    ? { ...config, lan: { ...config.lan, enabled: false } }
    : null;

/**
 * @param {object} deps
 * @param {string} deps.configPath
 * @param {Listen} deps.listen
 * @param {number} deps.preferredPort  a taken one falls back to any free port; 0 is any free port
 * @param {boolean} deps.shellAccess  what COCKPIT_ALLOW_LAN_LAUNCH=1 allows LAN viewers
 * @param {() => import("./lan-settings.mjs").Interfaces} [deps.interfaces]
 * @param {number} [deps.revalidateMs]  how often the address is checked while serving
 * @param {typeof rewriteConfigText} [deps.rewrite]
 */
export function createLanController({
  configPath,
  listen,
  preferredPort,
  shellAccess,
  interfaces = () => networkInterfaces(),
  revalidateMs = 5000,
  rewrite = rewriteConfigText,
}) {
  /** @type {LanStatus} */
  let status = { state: "off" };
  /** @type {{ listener: { close: () => Promise<void> }, name: string, address: string, url: string, timer: NodeJS.Timeout } | null} */
  let running = null;

  // Transitions run one at a time. Lock order: a config save's turn may wait for one of these, so one of
  // these must never wait for the config's save queue (see turnOff).
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();
  /** @template T @param {() => T | Promise<T>} transition @returns {Promise<T>} */
  function inTurn(transition) {
    const run = queue.then(transition);
    queue = run.catch(() => {});
    return run;
  }

  /** @returns {Promise<boolean>} whether it was serving */
  async function close() {
    if (!running) return false;
    const { listener, timer } = running;
    running = null;
    clearInterval(timer);
    await listener.close();
    return true;
  }

  /** @param {string} error @param {import("./public/lib/lan.js").LanInterface} [at] */
  async function fail(error, at) {
    await close();
    status = { state: "failed", ...(at ? { interface: at.name, address: at.address } : {}), error };
    console.warn(`cw-cockpit: LAN access stopped: ${error}`);
  }

  async function turnedOff() {
    if (await close()) console.log("cw-cockpit: LAN access off");
    status = { state: "off" };
  }

  /** @param {import("./public/lib/lan.js").LanInterface} at */
  async function serve(at) {
    const { name, address } = at;
    let port = preferredPort;
    try {
      port = await pickPort(preferredPort, address);
      const token = randomBytes(16).toString("hex");
      const listener = await listen(lanPolicy({ address, port, token, shellAccess }), port, address);
      const timer = setInterval(() => void inTurn(revalidate), revalidateMs);
      timer.unref();
      running = { listener, name, address, url: `http://${address}:${port}/?t=${token}`, timer };
    } catch (err) {
      return fail(`could not listen on ${address}:${port}: ${errMessage(err)}`, at);
    }
    status = { state: "on", interface: name, address, port };
    console.log(`cw-cockpit: LAN access on at http://${address}:${port} (${name})`);
  }

  async function revalidate() {
    if (!running) return;
    const { name, address } = running;
    const problem = liveAddressProblem(running, interfaces());
    if (problem) await fail(problem, { name, address });
  }

  async function applyNow() {
    const lan = await readLan(configPath);
    if (lan?.enabled !== true) return turnedOff();
    const [invalid] = lanProblems(lan);
    if (invalid) return fail(invalid);
    const problem = liveAddressProblem(lan.interface, interfaces());
    if (problem) return fail(problem, lan.interface);
    if (running?.name === lan.interface.name && running?.address === lan.interface.address) return;
    await close();
    await serve(lan.interface);
  }

  const stop = () => inTurn(turnedOff);

  /**
   * It is off but the file still says on: say so until the setting is saved.
   * @param {string} reason @returns {Promise<string>} what the operator is told
   */
  const reportUnsaved = (reason) =>
    inTurn(() => {
      const error = `LAN access is off for now, but the setting could not be saved, so it turns on again at the next start: ${reason}`;
      status = { state: "failed", error };
      console.error(`cw-cockpit: LAN access could not be turned off in the config: ${reason}`);
      return error;
    });

  return {
    /** Brings the listener in line with the saved setting. Never rejects: a failure is the status. */
    apply: () => inTurn(applyNow),
    stop,
    reportUnsaved,
    /**
     * Closes the listener, then saves the switch as off.
     * @returns {Promise<string | null>} null, or why it could not be saved
     */
    async turnOff() {
      await stop();
      /** @type {string | null} */
      let reason = null;
      try {
        await rewrite(configPath, withLanOff);
      } catch (err) {
        reason = errMessage(err);
      }
      // A save that finished while this one waited may have started it again from the old setting.
      await stop();
      return reason === null ? null : reportUnsaved(reason);
    },
    status: () => status,
    /** The address with its token, for whoever may manage LAN access; null while it is not served. */
    url: () => running?.url ?? null,
  };
}
