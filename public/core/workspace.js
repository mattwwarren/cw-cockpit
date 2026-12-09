// Mapping between sessions and workspace directories, from the lists the rail already polls.
import { KIND_TMUX } from "../lib/kinds.js";
import { state } from "./state.js";

// Where a session lives, from the lists the rail already polls.
export function dirOf(kind, sid) {
  if (kind === KIND_TMUX) return state.terminals.find((x) => x.name === sid)?.dir ?? "";
  return state.agents.find((x) => x.id === sid)?.cwd ?? "";
}

/** Where a session opened from this pane starts: its own directory, unless the pane names another. */
export const launchDirOf = (pane) => pane?.launchDir ?? pane?.dir ?? "";

// Absolute directory -> path relative to the workspace root. "" = the root itself (or an
// unknown, empty directory); null = a directory that is not under the root and cannot be mapped.
export function relDir(dir) {
  if (!dir) return "";
  // tmux records a session's directory as a realpath; the configured root may be a symlink
  // (or sit under one, as on macOS), so try both forms.
  for (const raw of [state.launchInfo.rootReal, state.launchInfo.root]) {
    const root = (raw ?? "").replace(/\/+$/, "");
    if (!root) continue;
    if (dir === root) return "";
    if (dir.startsWith(`${root}/`)) return dir.slice(root.length + 1);
  }
  return null;
}
