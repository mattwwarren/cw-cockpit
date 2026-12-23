// Port choice for the desktop window, and parsing of the port environment switches
// (COCKPIT_DESKTOP_PORT, COCKPIT_REMOTE_DEBUG_PORT).
//
// The window loads its UI from http://127.0.0.1:<port>, and browser storage (localStorage,
// where the pane layout is saved) is keyed by ORIGIN, port included. A random port per launch
// meant a new origin every time, so the saved layout survived an in-window reload but never an
// app restart. Prefer a stable port; fall back to any free one only if it is taken.

import { createServer } from "node:net";

export const DEFAULT_DESKTOP_PORT = 24821; // below the ephemeral ranges (Linux 32768+, macOS 49152+)
export const DEFAULT_LAN_PORT = 24822; // LAN access (lan-server.mjs): stable, so a firewall rule can name it

/**
 * Bind `port` on `host` just to learn whether it is available, then release it.
 * @param {number} port  0 asks the OS for any free port.
 * @param {string} host
 * @returns {Promise<number>} the port that was bound
 */
function probe(port, host) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close(() => reject(new Error("probe server has no TCP address")));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

/** A usable TCP port to bind (0, "any free port", is not one). @param {number} n */
const isPort = (n) => Number.isInteger(n) && n > 0 && n < 65536;

/**
 * An environment variable's port, or null when it is not a plain port number.
 * @param {string} raw
 * @returns {number | null}
 */
function portFromEnv(raw) {
  const port = Number(raw);
  return raw.trim() !== "" && isPort(port) ? port : null;
}

/**
 * The preferred port when it is free, otherwise any free port.
 * @param {number} [preferred]
 * @param {string} [host]
 * @returns {Promise<number>}
 */
export async function pickPort(preferred = DEFAULT_DESKTOP_PORT, host = "127.0.0.1") {
  if (isPort(preferred)) {
    try {
      return await probe(preferred, host);
    } catch {
      /* taken (a second window, or another program): fall through to any free port */
    }
  }
  return probe(0, host);
}

/**
 * Interpret COCKPIT_DESKTOP_PORT. Unset means the default; "0" means any free port (tests and
 * ad-hoc runs: a fresh origin, and the stable port left for the operator's own window). Anything
 * else that is not a usable port is reported instead of silently becoming a random port (which
 * would lose the saved layout with no explanation).
 * @param {string | undefined} raw
 * @returns {{ port: number, warning?: string }}
 */
export function parsePreferredPort(raw) {
  if (raw === undefined) return { port: DEFAULT_DESKTOP_PORT };
  if (raw.trim() === "0") return { port: 0 };
  const port = portFromEnv(raw);
  if (port !== null) return { port };
  return {
    port: DEFAULT_DESKTOP_PORT,
    warning: `ignoring COCKPIT_DESKTOP_PORT=${JSON.stringify(raw)} (not a port number); using ${DEFAULT_DESKTOP_PORT}`,
  };
}

/**
 * Interpret COCKPIT_REMOTE_DEBUG_PORT, the opt-in switch that exposes the window's Chrome DevTools
 * Protocol on loopback for live diagnosis (CPU, DOM size, traces) of a running app. Unset or empty
 * is off; a bad value is reported and stays off rather than guessing a port.
 * @param {string | undefined} raw
 * @returns {{ port: number | null, warning?: string }}
 */
export function parseDebugPort(raw) {
  if (raw === undefined || raw === "") return { port: null };
  const port = portFromEnv(raw);
  if (port !== null) return { port };
  return { port: null, warning: `ignoring COCKPIT_REMOTE_DEBUG_PORT=${JSON.stringify(raw)} (not a port number)` };
}
