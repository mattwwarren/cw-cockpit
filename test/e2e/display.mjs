// Processes and display for the e2e harness: a private Xvfb on a free display, a minimal window
// manager, and the small helpers they share (PATH lookup, output tail, SIGTERM-then-SIGKILL).
// Nothing here touches the operator's display.

import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

const LOG_TAIL_LINES = 40;
const STARTUP_TIMEOUT_MS = 30_000; // each of the X server and the window manager; files start in parallel
const NO_XVFB = "e2e needs Xvfb: install xorg-x11-server-Xvfb (Fedora/openSUSE) or xvfb (Debian/Ubuntu)";
const NO_WM = "e2e needs a window manager: install icewm (or openbox)";

/** @param {string} name */
function onPath(name) {
  return (process.env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => {
      try {
        accessSync(join(dir, name), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}

/** @param {number} ms */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Ring buffer of a child's output, so a failure can say what the app printed. */
export function tailOf(/** @type {import("node:child_process").ChildProcess} */ child) {
  /** @type {string[]} */
  const lines = [];
  const take = (/** @type {Buffer} */ chunk) => {
    lines.push(...chunk.toString().split("\n").filter(Boolean));
    if (lines.length > LOG_TAIL_LINES) lines.splice(0, lines.length - LOG_TAIL_LINES);
  };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  return () => lines.join("\n");
}

/** SIGTERM, then SIGKILL after a grace period; resolves once the process is gone. */
export async function killProcess(/** @type {import("node:child_process").ChildProcess} */ child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  const grace = sleep(3000).then(() => child.kill("SIGKILL"));
  await Promise.race([exited, grace]);
  await exited;
}

/**
 * Starts Xvfb on a free display chosen by the server itself (-displayfd), so parallel runs and the
 * operator's own :0 can never collide. Never falls back to the operator's display.
 * `-noreset`: without it the server resets when its last client leaves, which can be the readiness
 * xprop before the window manager has connected, and a window manager connecting then gets
 * "Can't open display".
 * @param {{width: number, height: number}} [size]
 * @returns {Promise<{child: import("node:child_process").ChildProcess, display: string, tail: () => string}>}
 */
export async function startXvfb(size) {
  const { width, height } = size ?? { width: 1280, height: 800 };
  if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0)) throw new Error("Invalid Xvfb dimensions");
  if (!onPath("Xvfb")) throw new Error(NO_XVFB);
  const child = spawn(
    "Xvfb",
    [
      "-displayfd",
      "3",
      "-screen",
      "0",
      `${width}x${height}x24`,
      "-nolisten",
      "tcp",
      "-noreset",
      ...(size ? ["-dpi", "96"] : []),
    ],
    {
      stdio: ["ignore", "pipe", "pipe", "pipe"],
    },
  );
  const tail = tailOf(child);
  const fdStream = /** @type {import("node:stream").Readable} */ (child.stdio[3]);
  const display = await new Promise((resolve, reject) => {
    let text = "";
    const late = () => reject(new Error(`Xvfb did not report a display in ${STARTUP_TIMEOUT_MS / 1000}s\n${tail()}`));
    const timer = setTimeout(late, STARTUP_TIMEOUT_MS);
    fdStream.on("data", (chunk) => {
      text += chunk.toString();
      if (text.includes("\n")) {
        clearTimeout(timer);
        resolve(text.trim());
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Xvfb exited (code ${code}) before reporting a display\n${tail()}`));
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  return { child, display: `:${display}`, tail };
}

/**
 * Starts icewm (else openbox) and waits until it is the display's window manager. Readiness is
 * probed with `xprop -root _NET_SUPPORTING_WM_CHECK`, which a running EWMH window manager sets.
 * xprop is not part of every minimal install (Debian: x11-utils); without it there is no reliable
 * probe, so the fallback is a bounded one-second wait plus a check that the WM did not die.
 */
export async function startWindowManager(/** @type {NodeJS.ProcessEnv} */ env) {
  const wm = ["icewm", "openbox"].find(onPath);
  if (!wm) throw new Error(NO_WM);
  const child = spawn(wm, [], { env, stdio: ["ignore", "pipe", "pipe"] });
  const tail = tailOf(child);
  const died = () => new Error(`${wm} exited (code ${child.exitCode}) on ${env.DISPLAY}\n${tail()}`);
  if (!onPath("xprop")) {
    await sleep(1000);
    if (child.exitCode !== null) throw died();
    return { child, name: wm };
  }
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw died();
    const probe = spawnSync("xprop", ["-root", "_NET_SUPPORTING_WM_CHECK"], { env, encoding: "utf8" });
    if (probe.status === 0 && /window id/.test(probe.stdout)) return { child, name: wm };
    await sleep(100);
  }
  throw new Error(
    `${wm} did not become the window manager of ${env.DISPLAY} in ${STARTUP_TIMEOUT_MS / 1000}s\n${tail()}`,
  );
}
