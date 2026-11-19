// What is still running inside a cockpit terminal, asked before a tab closes. A pane's own process is
// the shell (or the wrapper around a configured command), so a child of it is work the operator
// started: a foreground program or a background job. An idle shell has no children. A child that is
// itself a shell (a launcher whose command is `bash`) is looked through: only what runs in it counts,
// so a shell script that is busy on builtins alone reads as idle.

import { execFile } from "node:child_process";
import { basename } from "node:path";
import { LIST_SEPARATOR } from "./launcher.mjs";

/** `tmux list-panes -F`: session, the pane's own process, and whether the pane is dead. */
export const PANE_FORMAT = ["#{session_name}", "#{pane_pid}", "#{pane_dead}"].join(LIST_SEPARATOR);

const PS_ROW = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/;
const SHELLS = new Set(["sh", "bash", "dash", "zsh", "fish", "ksh", "csh", "tcsh", "nu"]);

/** @typedef {{ pid: number, command: string }} Child */

/**
 * Child processes by parent pid, from `ps -axo pid=,ppid=,comm=`. macOS prints a full path, and a
 * login shell's name can start with "-".
 * @param {string} text
 * @returns {Map<number, Child[]>}
 */
export function parseChildren(text) {
  /** @type {Map<number, Child[]>} */
  const children = new Map();
  for (const line of text.split("\n")) {
    const row = PS_ROW.exec(line);
    if (!row) continue;
    const parent = Number(row[2]);
    const child = { pid: Number(row[1]), command: basename(row[3] ?? "").replace(/^-/, "") };
    children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  return children;
}

/**
 * The commands at work under a process.
 * @param {number} pid
 * @param {Map<number, Child[]>} children
 * @returns {string[]}
 */
function workUnder(pid, children) {
  return (children.get(pid) ?? []).flatMap((child) =>
    SHELLS.has(child.command) ? workUnder(child.pid, children) : [child.command],
  );
}

/** @returns {Promise<string>} */
export function listProcesses() {
  return new Promise((resolve, reject) => {
    execFile("ps", ["-axo", "pid=,ppid=,comm="], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

/**
 * The commands running in each of the named sessions; a session with nothing running is absent.
 * @param {string[]} names
 * @param {{ listPanes: () => Promise<string>, listProcesses: () => Promise<string> }} sources
 * @returns {Promise<Record<string, string[]>>}
 */
export async function terminalActivity(names, sources) {
  const wanted = new Set(names);
  const [panes, processes] = await Promise.all([sources.listPanes(), sources.listProcesses()]);
  const children = parseChildren(processes);
  /** @type {Record<string, string[]>} */
  const running = {};
  for (const line of panes.split("\n")) {
    const [name = "", pid, dead] = line.split(LIST_SEPARATOR);
    if (!wanted.has(name) || dead === "1") continue;
    const commands = workUnder(Number(pid), children);
    if (commands.length) running[name] = [...(running[name] ?? []), ...commands];
  }
  return running;
}
