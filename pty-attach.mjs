// Joins one accepted WebSocket to a session: pty_bridge.py attaches to the Claude or tmux session in a
// PTY, its output goes to the page and the page's input and size go to it.

import { spawn } from "node:child_process";
import { join } from "node:path";
import { createPtyInput } from "./pty-input.mjs";
import { KIND_TMUX } from "./public/lib/kinds.js";

/** @typedef {import("ws").WebSocket} PtySocket */
/** @typedef {(ws: PtySocket, kind: string, id: string, url: URL) => void} Attach */

/**
 * @param {object} deps
 * @param {string} deps.appDir  the directory holding pty_bridge.py
 * @param {string} deps.tmuxSocket
 * @param {(output: import("node:stream").Readable, name: string) => () => Promise<boolean>} deps.watchAttach
 * @returns {Attach}
 */
export function createPtyAttach({ appDir, tmuxSocket, watchAttach }) {
  return function attach(ws, kind, id, url) {
    const rows = Math.max(5, Math.min(Number(url.searchParams.get("rows")) || 30, 200));
    const cols = Math.max(20, Math.min(Number(url.searchParams.get("cols")) || 100, 400));
    const child = spawn("python3", ["-I", join(appDir, "pty_bridge.py"), kind, id, String(rows), String(cols)], {
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      env: { ...process.env, COCKPIT_TMUX_SOCKET: tmuxSocket },
    });
    const control = child.stdio[3];
    /** @param {string} line */
    const writeControl = (line) => {
      if (control && "write" in control) control.write(line);
    };
    let stderr = "";
    child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-500)));
    const attachEnded = kind === KIND_TMUX ? watchAttach(child.stdout, id) : null;
    child.stdout.on("data", (d) => ws.readyState === ws.OPEN && ws.send(d, { binary: true }));
    child.on("exit", async (code) => {
      const serverGone = attachEnded && ws.readyState === ws.OPEN ? await attachEnded() : false;
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: "exit", code, stderr: stderr.trim(), serverGone }));
        ws.close();
      }
    });
    // Input from the page: tmux panes leave copy-mode before a typed key (pty-input.mjs).
    const input = createPtyInput({
      scroll: kind === KIND_TMUX ? { socket: tmuxSocket, session: id } : null,
      write: (data) => {
        if (child.stdin.writable) child.stdin.write(data);
      },
      resize: (rows, cols) => writeControl(`R ${rows} ${cols}\n`),
    });
    ws.on("message", input.onMessage);
    // Closing the socket detaches; the daemon keeps the session running.
    const stop = () => {
      input.dispose();
      child.kill("SIGTERM");
    };
    ws.on("close", stop);
    ws.on("error", stop);
  };
}
