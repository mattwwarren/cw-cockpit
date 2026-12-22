// Layout persistence: save the tab/pane layout to localStorage, restore it once the sources settle.
import { showRestoreNotice } from "../core/dom.js";
import { paneKindDef } from "../core/pane-kinds.js";
import { state } from "../core/state.js";
import { KEYS, store } from "../core/store.js";
import { lookupAgentIdentity } from "../lib/claude-agent.js";
import { LAYOUT_RESTORED_EVENT } from "../lib/events.js";
import { isServerTerminal, KIND_BOARD, KIND_TMUX } from "../lib/kinds.js";
import { cleanSpec, leavesOf, paneKey, pruneBoardSpecs, serializeNode, specLeaves } from "../lib/layout.js";
import { dotClass, isAttachable } from "../lib/sessions.js";
import { cleanTabName } from "../lib/tab-name.js";
import { createPane, disposePane } from "./panes.js";
import { makeSplit } from "./splits.js";
import { refreshTabGroups } from "./tab-groups.js";
import { activateTab, createTab } from "./tabs.js";

const RESTORE_GRACE_MS = 15000; // how long restore waits for a failed source to recover

export function saveLayout() {
  // pre-restore state and a reduced restored layout must not overwrite the saved one
  if (!state.restored || state.layoutFrozen) return;
  store.set(
    KEYS.layout,
    JSON.stringify({
      v: 1,
      active: state.tabList.indexOf(state.activeTab),
      tabs: state.tabList.map((t) => ({
        focus: t.focus?.key ?? null,
        root: serializeNode(t.root),
        ...(t.name ? { name: t.name } : {}),
      })),
    }),
  );
}

// Sources a saved layout leaf can be missing because of, not because its session ended.
// Filled while restoring: a leaf whose source is down is "skipped", a leaf whose source is up
// but whose session is absent is "gone" (correctly pruned).
const unavailable = new Set();
/** What the operator reads for each source in `unavailable`. */
const SOURCE_NAMES = { agents: "the Claude session list", terminals: "the terminal list" };
const built = []; // panes created by the restore in progress, for cleanup if it throws

// The live session behind a saved pane, or null when it is gone, or when its source cannot be
// trusted right now (agents failed, terminals failed, or terminals are off on a LAN bind where
// /api/terminals answers an empty list): then it is recorded in `unavailable` instead.
function liveSpec(kind, sid, savedLabel) {
  if (kind === KIND_TMUX) {
    if (!state.terminalsOk || !state.launchInfo.shellAccess) {
      unavailable.add("terminals");
      return null;
    }
    const term = state.terminals.find((x) => x.name === sid);
    if (term) return isServerTerminal(term) ? null : { kind, id: sid, label: term.label, dir: term.dir, dot: "" };
    // Gone with its tmux server (a reboot): keep the pane, offering to start it again.
    const ended = state.ended.find((x) => x.name === sid);
    return ended ? { kind, id: sid, label: ended.label, dir: ended.dir, dot: "", ended } : null;
  }
  if (!state.agentsOk) {
    unavailable.add("agents");
    return null;
  }
  const a = state.agents.find((x) => x.id === sid);
  const { sessionId: expectedSessionId } = lookupAgentIdentity(state.agents, sid);
  return a && isAttachable(a) ? { kind, id: sid, label: savedLabel, dot: dotClass(a), expectedSessionId } : null;
}

// Build nodes from a validated spec, skipping dead sessions and collapsing their splits.
function buildSpec(spec) {
  if (spec.t === "p") {
    const def = paneKindDef(spec.k);
    if (def) {
      // A registered kind restores itself (a preview has no session to look up).
      if (state.panes.has(paneKey(spec.k, spec.id)) && spec.k !== KIND_BOARD) return null;
      const pane = def.restore(spec);
      if (!pane) return null;
      built.push(pane);
      return pane.node;
    }
    const live = liveSpec(spec.k, spec.id, spec.label);
    if (!live || state.panes.has(paneKey(live.kind, live.id))) return null;
    const pane = createPane(live);
    built.push(pane);
    return pane.node;
  }
  const a = buildSpec(spec.a);
  const b = buildSpec(spec.b);
  if (!a || !b) return a ?? b;
  return makeSplit(spec.d, spec.r, a, b);
}

// The saved layout as {active, tabs:[{spec, focus}]}; malformed tabs are dropped.
function readSaved() {
  let saved = null;
  try {
    saved = JSON.parse(store.get(KEYS.layout) ?? "null");
  } catch {
    saved = null;
  }
  if (saved?.v !== 1 || !Array.isArray(saved.tabs)) return { active: -1, tabs: [] };
  const tabs = pruneBoardSpecs(
    saved.tabs.map((t) => ({ spec: cleanSpec(t?.root), focus: t?.focus, name: cleanTabName(t?.name) })),
  );
  return { active: saved.active, tabs };
}

// True when the source behind a saved leaf kind has an answer we can act on: agents answered
// OK, or terminals answered OK / are permanently off on this bind (waiting would not help).
const sourceDecided = (kind) =>
  paneKindDef(kind)?.sourceDecided?.() ??
  (kind === KIND_TMUX ? state.terminalsOk || !state.launchInfo.shellAccess : state.agentsOk);

function restoreLayout(saved) {
  unavailable.clear();
  built.length = 0;
  let wanted = null;
  try {
    for (const [i, { spec, focus, name }] of saved.tabs.entries()) {
      const root = spec ? buildSpec(spec) : null;
      if (!root) continue;
      const ls = leavesOf(root);
      const tab = createTab(root, ls.find((p) => p.key === focus) ?? ls[0], name);
      if (i === saved.active) wanted = tab;
    }
  } catch (e) {
    // No half-built tab: dispose panes that never reached a tab. The layout is then partial,
    // so freeze saving rather than overwrite the stored one with it.
    for (const p of built) if (!p.tab) disposePane(p);
    state.layoutFrozen = true;
    throw e;
  }
  if (unavailable.size) {
    // FREEZE: some saved panes were skipped because their SOURCE was down (not because the
    // session ended). saveLayout() serializes only the live tabs, so the first click would
    // erase those panes from storage for good, and a tab whose panes were all skipped would
    // vanish. While frozen the stored layout is never rewritten, so the next launch (with
    // the source back) restores everything. Do not remove this as "dead weight".
    state.layoutFrozen = true;
    const down = [...unavailable].map((source) => SOURCE_NAMES[source]).join(" and ");
    const [are, lists] = unavailable.size > 1 ? ["are", "both lists are"] : ["is", "the list is"];
    showRestoreNotice(
      `some saved panes could not be restored because ${down} ${are} unavailable; layout changes are not saved this session; the skipped panes are still saved, so restart the cockpit once ${lists} available to bring them back`,
    );
  }
  if (!state.activeTab) activateTab(wanted ?? state.tabList[0] ?? null, { restore: true });
}

// Restore once every source has been attempted (settled) AND every source the saved layout
// uses has answered OK, or RESTORE_GRACE_MS has passed since then (a source that failed once
// and recovers on the next poll is therefore still restored). A source the layout does not
// use never delays anything. `restored` flips only AFTER restoreLayout(), so the
// activateTab() calls inside it cannot save; the finally keeps a throw from retrying on
// every later poll.
export function tryRestore() {
  if (state.restored || !state.agentsSettled || !state.terminalsSettled || !state.launchersSettled) return;
  state.restoreSince ??= Date.now();
  const saved = readSaved();
  const kinds = new Set(saved.tabs.flatMap((t) => (t.spec ? specLeaves(t.spec).map((l) => l.k) : [])));
  if (![...kinds].every(sourceDecided) && Date.now() - state.restoreSince < RESTORE_GRACE_MS) return;
  try {
    restoreLayout(saved);
  } finally {
    state.restored = true;
    try {
      refreshTabGroups();
    } finally {
      window.dispatchEvent(new Event(LAYOUT_RESTORED_EVENT));
    }
  }
}
