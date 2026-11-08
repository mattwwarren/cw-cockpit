// Launching: start a session in a workspace directory, or split a pane with a new one.
import { getJson, postJson } from "../core/api.js";
import { reportError, setTreeMsg } from "../core/dom.js";
import { LAN_TERMINALS_OFF, state } from "../core/state.js";
import { relDir } from "../core/workspace.js";
import { KIND_TMUX } from "../lib/kinds.js";
import { paneKey } from "../lib/layout.js";
import { shortCwd } from "../lib/sessions.js";
import { showLauncherMenu } from "./menu.js";
import { createPane, focusPane } from "./panes.js";
import { saveLayout, tryRestore } from "./persistence.js";
import { pollTerminals } from "./polling.js";
import { insertSplit } from "./splits.js";
import { openSession } from "./tabs.js";

export async function refreshLaunchers() {
  try {
    state.launchInfo = await getJson("/api/launchers");
    state.launchRoot = state.launchInfo.root.split("/").filter(Boolean).pop() ?? "workspace";
    const warnings = state.launchInfo.warnings;
    if (warnings?.length)
      setTreeMsg(`config: ${warnings[0]}${warnings.length > 1 ? ` (+${warnings.length - 1} more)` : ""}`, true);
    else if (!state.launchInfo.shellAccess) setTreeMsg(LAN_TERMINALS_OFF);
  } catch (e) {
    setTreeMsg(`launchers: ${e.message}`, true);
  } finally {
    state.launchersSettled = true;
    tryRestore();
  }
}

const requestLaunch = (path, launcherId) => postJson("/api/launch", { path, launcher: launcherId });

// Launch in a workspace directory and open the new session in its own tab.
export async function launch(path, launcherId) {
  setTreeMsg(`launching in ${path || state.launchRoot}…`);
  try {
    const body = await requestLaunch(path, launcherId);
    setTreeMsg("");
    await pollTerminals();
    openSession({ kind: KIND_TMUX, id: body.name, label: body.label, dot: "" });
  } catch (e) {
    reportError(e.message);
  }
}

export function launchDefault(path) {
  if (!state.launchInfo.shellAccess) return setTreeMsg(LAN_TERMINALS_OFF, true);
  if (!state.launchInfo.default) return setTreeMsg("no default launcher configured", true);
  launch(path, state.launchInfo.default);
}

// -- split a pane: new session in the same directory, as a sibling in the layout --
// A plain login shell: the preset with id "terminal" if it is a shell, else the first shell
// preset. Never falls back to the config default (that may be an agent such as claude).
const quickLauncher = () => {
  const shells = state.launchInfo.launchers.filter((l) => l.shell === true);
  return (shells.find((l) => l.id === "terminal") ?? shells[0])?.id ?? null;
};

export async function splitPane(pane, direction, launcherId) {
  if (!state.launchInfo.shellAccess) return reportError(LAN_TERMINALS_OFF);
  const id = launcherId ?? quickLauncher();
  if (!id) return reportError("no plain terminal preset; add one with command null in Edit launchers");
  const mapped = relDir(pane.dir);
  const path = mapped ?? "";
  // "Same directory" cannot be honored for a directory outside the root: say so, launch in the root.
  const notice = mapped === null ? `${shortCwd(pane.dir)} is outside the workspace root; opened in the root` : "";
  setTreeMsg(notice || `splitting in ${path || state.launchRoot}…`);
  try {
    const body = await requestLaunch(path, id);
    if (notice) reportError(notice);
    else setTreeMsg("");
    await pollTerminals();
    const spec = { kind: KIND_TMUX, id: body.name, label: body.label, dot: "" };
    if (pane.closed || !pane.tab) return openSession(spec); // the source pane went away meanwhile
    const fresh = state.panes.get(paneKey(spec.kind, spec.id)) ?? createPane(spec);
    if (!fresh.tab) insertSplit(pane, fresh, direction);
    focusPane(fresh);
    saveLayout();
  } catch (e) {
    reportError(e.message);
  }
}

function chooseLauncherFor(pane, direction, anchor) {
  const rect = anchor.getBoundingClientRect();
  showLauncherMenu({
    title: `split ${direction === "row" ? "right" : "down"} · ${relDir(pane.dir) || state.launchRoot}`,
    x: rect.left,
    y: rect.bottom,
    onPick: (launcherId) => splitPane(pane, direction, launcherId),
  });
}

// click = quick split; shift-click / right-click / touch long-press = pick a launcher.
export function wireSplitButton(btn, pane, direction) {
  let pressTimer = null;
  let longPressed = false;
  btn.addEventListener("click", (e) => {
    if (longPressed) {
      longPressed = false; // the release after a long-press is not a click
      return;
    }
    if (e.shiftKey) chooseLauncherFor(pane, direction, btn);
    else splitPane(pane, direction);
  });
  btn.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    chooseLauncherFor(pane, direction, btn);
  });
  btn.addEventListener("pointerdown", (e) => {
    longPressed = false;
    if (e.pointerType !== "touch") return;
    pressTimer = setTimeout(() => {
      longPressed = true;
      chooseLauncherFor(pane, direction, btn);
    }, 500);
  });
  for (const ev of ["pointerup", "pointercancel", "pointermove"])
    btn.addEventListener(ev, () => clearTimeout(pressTimer));
}
