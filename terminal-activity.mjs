// What is still running inside a cockpit terminal, asked before a tab closes. A pane's own process is
// the shell (or the wrapper around a configured command): when it is anything else (`exec vim`), that
// program is the work. Under a shell, a child is work the operator started: a foreground program or a
// background job, and an idle shell has none. A child that is itself a shell is looked through when it
// is a bare interactive shell (a launcher whose command is `bash`), and is work when it runs a script
// or a `-c` command, even while that script is busy on builtins alone.

import { execFile } from "node:child_process";
import { basename } from "node:path";
import { LIST_SEPARATOR } from "./launcher.mjs";

/** `tmux list-panes -F`: session, the pane's own process, and whether the pane is dead. */
export const PANE_FORMAT = ["#{session_name}", "#{pane_pid}", "#{pane_dead}"].join(LIST_SEPARATOR);

const PS_ROW = /^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/;
const SHELLS = new Set(["sh", "bash", "dash", "zsh", "fish", "ksh", "csh", "tcsh", "nu"]);
// Shell options whose value is the next word, so that word is not a script to run.
const TAKES_VALUE = new Set(["-o", "-O", "+O", "--rcfile", "--init-file"]);

/** @typedef {{ pid: number, parent: number, command: string, args: string }} Proc */

/**
 * The process table, from `ps -axo pid=,ppid=,args=`. A process is named by the file name of its
 * argv[0], not by `comm`: Linux cuts comm to 15 characters and node renames its own to "MainThread".
 * macOS prints a full path, and a login shell's argv[0] starts with "-".
 * @param {string} text
 * @returns {Map<number, Proc>}
 */
export function parseProcesses(text) {
  /** @type {Map<number, Proc>} */
  const procs = new Map();
  for (const line of text.split("\n")) {
    const row = PS_ROW.exec(line);
    if (!row) continue;
    const pid = Number(row[1]);
    const args = row[3] ?? "";
    const command = basename(args.split(/\s/)[0] ?? "").replace(/^-/, "");
    procs.set(pid, { pid, parent: Number(row[2]), command, args });
  }
  return procs;
}

/**
 * What a shell is running by its command line: null for a bare interactive shell, otherwise a name
 * for the work ("bash build.sh", "sh -c").
 * @param {Proc} shell
 * @returns {string | null}
 */
export function shellWork(shell) {
  const words = shell.args.split(/\s+/).slice(1);
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    if (TAKES_VALUE.has(word)) i++;
    else if (/^-[a-z]*c[a-z]*$/i.test(word)) return `${shell.command} -c`;
    else if (word === "--") return words[i + 1] ? `${shell.command} ${basename(words[i + 1] ?? "")}` : null;
    else if (!/^[-+]/.test(word) && word !== "") return `${shell.command} ${basename(word)}`;
  }
  return null;
}

/**
 * The commands at work under a process.
 * @param {number} pid
 * @param {Map<number, Proc[]>} children
 * @returns {string[]}
 */
function workUnder(pid, children) {
  return (children.get(pid) ?? []).flatMap((child) => {
    if (!SHELLS.has(child.command)) return [child.command];
    const work = shellWork(child);
    return work ? [work] : workUnder(child.pid, children);
  });
}

/** The process table; see parseProcesses. @returns {Promise<string>} */
export function listProcesses() {
  return new Promise((resolve, reject) => {
    const opts = { timeout: 5000, maxBuffer: 16 * 1024 * 1024 };
    execFile("ps", ["-axo", "pid=,ppid=,args="], opts, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/**
 * The commands running in each of the named sessions; a session with nothing running is absent.
 * Throws when tmux names no process for a live pane, so the caller asks rather than guesses.
 * @param {string[]} names
 * @param {{ listPanes: () => Promise<string>, listProcesses: () => Promise<string> }} sources
 * @returns {Promise<Record<string, string[]>>}
 */
export async function terminalActivity(names, sources) {
  const wanted = new Set(names);
  const [panes, processes] = await Promise.all([sources.listPanes(), sources.listProcesses()]);
  const procs = parseProcesses(processes);
  /** @type {Map<number, Proc[]>} */
  const children = new Map();
  for (const proc of procs.values()) children.set(proc.parent, [...(children.get(proc.parent) ?? []), proc]);
  /** @type {Record<string, string[]>} */
  const running = {};
  for (const line of panes.split("\n")) {
    const [name = "", pid = "", dead] = line.split(LIST_SEPARATOR);
    if (!wanted.has(name) || dead === "1") continue;
    if (!/^[1-9]\d*$/.test(pid)) throw new Error(`tmux named no process for ${name}`);
    const own = procs.get(Number(pid));
    const commands = own && !SHELLS.has(own.command) ? [own.command] : workUnder(Number(pid), children);
    if (commands.length) running[name] = [...(running[name] ?? []), ...commands];
  }
  return running;
}
