// Launching: start a session in a workspace directory, or split a pane with a new one.
import { getJson, postJson } from "../core/api.js";
import { reportError, setTreeMsg, treeList } from "../core/dom.js";
import { askLaunchInputs } from "../core/launch-inputs.js";
import { onLongPress } from "../core/long-press.js";
import { LAN_TERMINALS_OFF, state } from "../core/state.js";
import { launchDirOf, relDir } from "../core/workspace.js";
import { KIND_TMUX } from "../lib/kinds.js";
import { paneKey } from "../lib/layout.js";
import { shortCwd } from "../lib/sessions.js";
import { withAppKeys, withMainKeys } from "../lib/shortcuts.js";
import { applyAppearance } from "./appearance.js";
import { applyKeepAwake } from "./keep-awake.js";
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
    state.shortcuts = withAppKeys(state.launchInfo.effectiveBindings, withMainKeys(state.launchInfo.mainBindings));
    applyAppearance(state.launchInfo.appearance);
    applyKeepAwake(state.launchInfo.keepAwake);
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

const requestLaunch = (path, launcherId, values) => postJson("/api/launch", { path, launcher: launcherId, values });

async function valuesFor(launcherId, returnFocus) {
  const launcher = state.launchInfo.launchers.find((l) => l.id === launcherId);
  if (!launcher?.inputs?.length) return {};
  return askLaunchInputs(launcher.label, launcher.inputs, returnFocus, {
    clientSuggestions: state.cw.clientNames,
    clientFeedReady: state.cw.sources.status?.ok === true && !state.cw.clientNamesStale,
    clientFeedStale: state.cw.clientNamesStale,
  });
}

// Launch in a workspace directory and open the new session in its own tab.
export async function launch(path, launcherId, returnFocus = () => null) {
  const values = await valuesFor(launcherId, returnFocus);
  if (values === null) return;
  setTreeMsg(`launching in ${path || state.launchRoot}…`);
  try {
    const body = await requestLaunch(path, launcherId, values);
    setTreeMsg("");
    await pollTerminals();
    openSession({ kind: KIND_TMUX, id: body.name, label: body.label, dot: "" });
  } catch (e) {
    reportError(e.message);
    returnFocus();
  }
}

export function launchDefault(path) {
  if (!state.launchInfo.shellAccess) return setTreeMsg(LAN_TERMINALS_OFF, true);
  if (!state.launchInfo.default) return setTreeMsg("no default launcher configured", true);
  launch(
    path,
    state.launchInfo.default,
    () =>
      [...treeList.querySelectorAll(".noderow")]
        .find((row) => row.getAttribute("data-path") === path)
        ?.querySelector(".node") ?? null,
  );
}

// -- split a pane: new session in the same directory, as a sibling in the layout --
// A plain login shell: the preset with id "terminal" if it is a shell, else the first shell
// preset. Never falls back to the config default (that may be an agent such as claude).
const quickLauncher = () => {
  const shells = state.launchInfo.launchers.filter((l) => l.shell === true);
  return (shells.find((l) => l.id === "terminal") ?? shells[0])?.id ?? null;
};

export async function splitPane(pane, direction, launcherId, returnFocus = () => null) {
  if (!state.launchInfo.shellAccess) return reportError(LAN_TERMINALS_OFF);
  const id = launcherId ?? quickLauncher();
  if (!id) return reportError("no plain terminal preset; add one with command null in Edit launchers");
  const values = await valuesFor(id, returnFocus);
  if (values === null) return;
  const mapped = relDir(launchDirOf(pane));
  const path = mapped ?? "";
  // "Same directory" cannot be honored for a directory outside the root: say so, launch in the root.
  const notice =
    mapped === null ? `${shortCwd(launchDirOf(pane))} is outside the workspace root; opened in the root` : "";
  setTreeMsg(notice || `splitting in ${path || state.launchRoot}…`);
  try {
    const body = await requestLaunch(path, id, values);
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
    returnFocus();
  }
}

function chooseLauncherFor(pane, direction, anchor) {
  const rect = anchor.getBoundingClientRect();
  showLauncherMenu({
    title: `split ${direction === "row" ? "right" : "down"} · ${relDir(launchDirOf(pane)) || state.launchRoot}`,
    x: rect.left,
    y: rect.bottom,
    returnFocus: () => anchor,
    onPick: (launcherId, returnFocus) => splitPane(pane, direction, launcherId, returnFocus),
  });
}

// click = quick split; shift-click / right-click / touch long-press = pick a launcher.
export function wireSplitButton(btn, pane, direction) {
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
  btn.addEventListener("pointerdown", () => {
    longPressed = false;
  });
  onLongPress(btn, () => {
    longPressed = true;
    chooseLauncherFor(pane, direction, btn);
  });
}
