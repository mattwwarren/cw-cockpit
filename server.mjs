// Serves Claude sessions, the cw queue and xterm.js attachments, and launches agents/terminals in workspaces.
// This file reads the environment and starts the listener; the APIs are in cockpit-app.mjs.
// Security model (this server can type into your agents and open shells):
//  - binds 127.0.0.1 by default
//  - every request needs the random per-run token printed at startup
//  - the Host header must be one we serve (blocks DNS rebinding)
//  - WebSocket upgrades and POSTs require a same-origin Origin header (blocks CSWSH/CSRF)
//  - session ids / names are validated before anything is spawned
//  - launching, and attaching to terminals or Claude, requires loopback or COCKPIT_ALLOW_LAN_LAUNCH=1
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSystemAgentsReader, withValidatedCwSessionIds } from "./claude-agents.mjs";
import { createCockpitApp } from "./cockpit-app.mjs";
import { readArtServerUrl } from "./config-editor.mjs";
import { createFeed } from "./cw_feed.mjs";
import { cwFeedConfig } from "./cw-feed-config.mjs";
import { runCw } from "./cw-run.mjs";
import { createLanController } from "./lan-server.mjs";
import { DEFAULT_TMUX_SOCKET } from "./launcher.mjs";
import { recordsFor } from "./records-config.mjs";

const PORT = Number(process.env.PORT ?? 4777);
// Bind address. Default is loopback. For LAN/phone use, set COCKPIT_HOST to the
// machine's specific LAN IP (never 0.0.0.0, so docker bridges etc. stay closed).
const HOST = process.env.COCKPIT_HOST ?? "127.0.0.1";
export const CONFIG_PATH = process.env.COCKPIT_CONFIG ?? join(homedir(), ".config", "cw-cockpit", "config.json");
const TMUX_SOCKET = process.env.COCKPIT_TMUX_SOCKET ?? DEFAULT_TMUX_SOCKET;
const IS_LOOPBACK = HOST === "localhost" || HOST === "::1" || HOST.startsWith("127.");
// A plain-terminal launch is a shell, and a Claude session runs commands for whoever types into it. Over
// the LAN that is one leaked token away from a stranger's shell, so both are opt-in there.
const ALLOW_LAN_LAUNCH = process.env.COCKPIT_ALLOW_LAN_LAUNCH === "1";
const SHELL_ACCESS = IS_LOOPBACK || ALLOW_LAN_LAUNCH;
// Host allowlist (blocks DNS rebinding) and the matching same-origin set.
const allowedHosts = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`, `127.0.0.1:${PORT}`]);
/** @type {import("./http-guards.mjs").ListenerPolicy} */
const policy = {
  allowedHosts,
  allowedOrigins: new Set([...allowedHosts].map((h) => `http://${h}`)),
  token: process.env.COCKPIT_TOKEN ?? randomBytes(16).toString("hex"),
  shellAccess: SHELL_ACCESS,
  claudeAttach: SHELL_ACCESS,
  mayManageLan: IS_LOOPBACK,
};

const app = createCockpitApp({
  appDir: dirname(fileURLToPath(import.meta.url)),
  configPath: CONFIG_PATH,
  serverConfigPath: process.env.COCKPIT_SERVER_CONFIG ?? join(homedir(), ".config", "cw-cockpit", "servers.json"),
  tmuxSocket: TMUX_SOCKET,
  sessions: recordsFor(process.env, TMUX_SOCKET),
  recording: SHELL_ACCESS,
  artServerUrl: await readArtServerUrl(CONFIG_PATH, process.env.COCKPIT_ART_URL),
  // All viewers share the demand-driven feed.
  feed: createFeed({ run: withValidatedCwSessionIds(runCw), ...(await cwFeedConfig(CONFIG_PATH)) }),
  listAgents: createSystemAgentsReader().list,
});

/**
 * Serves the LAN as the config's `lan` setting says, for as long as this process runs. The desktop app calls
 * it (main.mjs); a server started by hand never does and ignores the setting.
 * @param {number} preferredPort
 */
export async function startLanAccess(preferredPort) {
  const lan = createLanController({
    configPath: CONFIG_PATH,
    listen: app.listen,
    preferredPort,
    shellAccess: ALLOW_LAN_LAUNCH,
  });
  app.useLan(lan);
  await lan.apply();
}

await app.listen(policy, PORT, HOST);
console.log(`cw-cockpit listening: http://${HOST}:${PORT}/?t=${policy.token}`);
if (!SHELL_ACCESS)
  console.log("terminals and Claude attach disabled (non-loopback bind); COCKPIT_ALLOW_LAN_LAUNCH=1 enables them");
