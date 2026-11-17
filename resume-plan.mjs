// How a recorded terminal is started again: which command, in which directory. Pure policy over a
// record and the current launcher config; terminals-api.mjs runs it.

import { basename, relative, sep } from "node:path";
import { RequestError, resolveInRoot } from "./launcher.mjs";
import { templateNames } from "./public/lib/template-values.js";

/** @typedef {import("./launcher.mjs").Launcher} Launcher */
/** @typedef {import("./session-records.mjs").SessionRecord} SessionRecord */
/** @typedef {import("./claude-sessions.mjs").ClaudeLink} ClaudeLink */

/**
 * The argv that brings a recorded terminal back. When a Claude Code conversation was running in it,
 * that conversation resumes: a `claude` launcher keeps its own flags, minus worktree flags (the
 * conversation already lives in its worktree, and `-w` would make a new one) and flags that pick a
 * different conversation, plus `--resume <id>`; a login-shell terminal (Claude started by hand)
 * runs `claude --resume <id>`, with the shell back when it exits. Any other launcher, or a terminal
 * with no conversation, starts again exactly as configured.
 * @param {string[] | null} command  the launcher's configured argv (null: a login shell)
 * @param {ClaudeLink | null} claude
 */
export function resumeArgv(command, claude) {
  if (claude === null) return command;
  if (command === null) return ["claude", "--resume", claude.sessionId];
  if (basename(command[0] ?? "") !== "claude") return command;
  const out = [];
  for (let i = 0; i < command.length; i++) {
    const arg = /** @type {string} */ (command[i]);
    const next = command[i + 1];
    const takesOptionalValue = arg === "-w" || arg === "--worktree" || arg === "-r" || arg === "--resume";
    if (i > 0 && takesOptionalValue) {
      if (next !== undefined && !next.startsWith("-")) i++;
      continue;
    }
    if (i > 0 && arg === "--session-id") {
      i++;
      continue;
    }
    if (i > 0 && (arg === "-c" || arg === "--continue" || /^--(worktree|resume|session-id)=/.test(arg))) continue;
    out.push(arg);
  }
  return [...out, "--resume", claude.sessionId];
}

/**
 * The first of `candidates` that still exists inside the workspace root (realpath containment, so a
 * symlink pointing out does not count).
 * @param {string} root
 * @param {string[]} candidates  absolute directories, best first
 */
export async function resumeDir(root, candidates) {
  const { realRoot } = await resolveInRoot(root, "");
  for (const dir of candidates) {
    try {
      return (await resolveInRoot(root, relative(realRoot, dir).split(sep).join("/"))).abs;
    } catch {
      // gone, outside the root, or not a directory any more: try the next one
    }
  }
  throw new RequestError(`the terminal's directory no longer exists: ${candidates.at(-1)}`, 404);
}

/**
 * What to run to resume `record`: the launcher (with its resume command) and the directory, the
 * conversation's own (a `claude -w` worktree) when it still exists, else where it was launched.
 * @param {SessionRecord} record
 * @param {{ root: string, launchers: Launcher[] }} cfg
 */
export async function planResume(record, cfg) {
  const launcher = cfg.launchers.find((l) => l.id === record.launcher);
  if (!launcher) throw new RequestError(`launcher "${record.launcher}" is no longer configured`, 404);
  if (templateNames(launcher.command, RequestError).length > 0)
    throw new RequestError(`${launcher.label} asks for values when it starts; start it again from the directory menu`);
  const command = resumeArgv(launcher.command, record.claude);
  const cwd = await resumeDir(cfg.root, record.claude ? [record.claude.cwd, record.dir] : [record.dir]);
  return { cwd, launcher: { ...launcher, command } };
}
