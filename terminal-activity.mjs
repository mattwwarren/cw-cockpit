// What is still running inside a cockpit terminal, asked before a tab closes. A pane's own process is
// the shell (or the wrapper around a configured command): when it is anything else (`exec vim`), that
// program is the work. Under a shell, a child is work the operator started: a foreground program or a
// background job, and an idle shell has none. A child that is itself a shell is looked through when it
// is a bare interactive shell (a launcher whose command is `bash`), and is work when it runs a script
// or a `-c` command, or is a subshell its parent forked (`( ... ) &`), even while busy on builtins
// alone. Not seen: a shell fed its script on stdin (`curl ... | sh`) between the commands it runs.

import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { basename } from "node:path";
import { LIST_SEPARATOR } from "./launcher.mjs";

/** `tmux list-panes -F`: session, the pane's own process, and whether the pane is dead. */
export const PANE_FORMAT = ["#{session_name}", "#{pane_pid}", "#{pane_dead}"].join(LIST_SEPARATOR);

const PS_ROW = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*?)\s*$/;
// The operator's own login shell counts too: launcher.mjs starts terminals in it.
const SHELLS = new Set(
  ["sh", "bash", "dash", "ash", "zsh", "fish", "ksh", "mksh", "oksh", "yash", "csh", "tcsh"]
    .concat(["nu", "elvish", "xonsh", "pwsh", "rc", "es", basename(process.env.SHELL ?? "")])
    .filter(Boolean),
);
// Shell options whose value is the next word, so that word is not a script to run.
const TAKES_VALUE = new Set(["-o", "-O", "+O", "--rcfile", "--init-file"]);
// How many spaces in a command line are tried as the end of a program path that holds spaces.
const MAX_PATH_SPACES = 16;

/** @typedef {{ pid: number, parent: number, tty: string, command: string, args: string }} Proc */

/** @param {string} path */
function isFileOnDisk(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * argv[0] of a command line. `ps` does not quote it, so a program path with spaces in it
 * ("/Users/A B/.nvm/bin/node x.js") ends where the longest prefix that is a file ends.
 * @param {string} args
 * @param {(path: string) => boolean} isFile
 */
function argv0(args, isFile) {
  const first = args.split(/\s/)[0] ?? "";
  if (!first.startsWith("/") || isFile(first)) return first;
  const ends = [...args.matchAll(/ /g)].map((m) => m.index).slice(0, MAX_PATH_SPACES);
  for (const end of [args.length, ...ends.reverse()]) if (isFile(args.slice(0, end))) return args.slice(0, end);
  return first;
}

/**
 * The process table, from `ps -axo pid=,ppid=,tty=,args=`. A process is named by the file name of its
 * argv[0], not by `comm`: Linux cuts comm to 15 characters and node renames its own to "MainThread".
 * macOS prints a full path, and a login shell's argv[0] starts with "-".
 * @param {string} text
 * @param {(path: string) => boolean} [isFile]
 * @returns {Map<number, Proc>}
 */
export function parseProcesses(text, isFile = isFileOnDisk) {
  /** @type {Map<number, Proc>} */
  const procs = new Map();
  for (const line of text.split("\n")) {
    const row = PS_ROW.exec(line);
    if (!row) continue;
    const pid = Number(row[1]);
    const args = row[4] ?? "";
    const command = basename(argv0(args, isFile)).replace(/^-/, "");
    procs.set(pid, { pid, parent: Number(row[2]), tty: row[3] ?? "", command, args });
  }
  return procs;
}

/**
 * What a shell is running by its command line: null for a bare interactive shell, otherwise a name
 * for the work ("bash build.sh", "sh -c"). Shell flags are case-sensitive: `-C` is noclobber.
 * @param {Proc} shell
 * @returns {string | null}
 */
export function shellWork(shell) {
  const words = shell.args.split(/\s+/).slice(1);
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    if (TAKES_VALUE.has(word)) i++;
    else if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(word)) return `${shell.command} -c`;
    else if (word === "--") return words[i + 1] ? `${shell.command} ${basename(words[i + 1] ?? "")}` : null;
    else if (!/^[-+]/.test(word) && word !== "") return `${shell.command} ${basename(word)}`;
  }
  return null;
}

/**
 * The commands at work under a shell.
 * @param {Proc} shell
 * @param {Map<number, Proc[]>} children
 * @returns {string[]}
 */
function workUnder(shell, children) {
  return (children.get(shell.pid) ?? []).flatMap((child) => {
    if (!SHELLS.has(child.command)) return [child.command];
    // A subshell is a fork: it keeps its parent's command line and terminal, and lives only while it has
    // work. A fork on a terminal of its own (zsh's zpty, used by async prompts) is a helper that idles.
    const fork = child.args === shell.args && child.tty === shell.tty;
    const work = shellWork(child) ?? (fork ? `${child.command} subshell` : null);
    return work ? [work] : workUnder(child, children);
  });
}

/** The process table; see parseProcesses. @returns {Promise<string>} */
export function listProcesses() {
  return new Promise((resolve, reject) => {
    const opts = { timeout: 5000, maxBuffer: 16 * 1024 * 1024 };
    execFile("ps", ["-axo", "pid=,ppid=,tty=,args="], opts, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/**
 * The commands running in each of the named sessions; a session with nothing running is absent.
 * Throws when a live pane's process cannot be found, so the caller asks rather than guesses.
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
    const own = /^[1-9]\d*$/.test(pid) ? procs.get(Number(pid)) : undefined;
    if (!own) throw new Error(`the process of ${name} was not found`);
    const commands = SHELLS.has(own.command) ? workUnder(own, children) : [own.command];
    if (commands.length) running[name] = [...(running[name] ?? []), ...commands];
  }
  return running;
}
