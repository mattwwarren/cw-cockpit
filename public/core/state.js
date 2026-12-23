// The cockpit's one shared mutable state object. Modules read and write `state.x`; there is no
// module-level `let` shared across modules (module-private state stays private in its own file).

import { createBoardPoll } from "../lib/board/list.js";
import { UNSETTLED_POLL } from "../lib/kinds.js";
import { SHORTCUTS } from "../lib/shortcuts.js";

export const LAN_TERMINALS_OFF = "terminals are disabled on a LAN bind (COCKPIT_ALLOW_LAN_LAUNCH=1 enables)";
export const LAN_CLAUDE_OFF =
  "Attaching to Claude is off on this LAN server. Set COCKPIT_ALLOW_LAN_LAUNCH=1 on the server to enable it.";

export const state = {
  // A tab holds a layout tree of panes. Leaf = one terminal pane; split = two
  // children and a draggable divider. Every pane owns its own xterm + WebSocket.
  //   pane: {key, kind, sid, label, dir, tab, node, el, dot, labelEl, body, host, banner, term, fit, ro, ws, input, mounted, closed}
  //   node: {type:"leaf", pane, el, parent} | {type:"split", dir:"row"|"col", ratio, a, b, el, parent}
  panes: new Map(), // key -> pane (every pane that is in a layout, mounted or not)
  tabList: [], // {el, main, dot, label, view, root, focus}
  activeTab: null,
  agents: [],
  agentPoll: UNSETTLED_POLL,
  // Restore waits until each source has been ATTEMPTED once (settled), whether or not it
  // succeeded: otherwise a user without `claude` (/api/agents answers 502) never restores
  // or saves a layout. The *Ok flags say which sources can be trusted as "session gone".
  agentsOk: false,
  agentsSettled: false,
  terminalsOk: false,
  terminalsSettled: false,
  launchersSettled: false,
  restored: false,
  restoreSince: null, // when every source first settled (starts the restore grace period)
  layoutFrozen: false, // see restoreLayout(): saved panes were skipped, never overwrite storage
  cw: { ready: false, stale: true, clients: [], sources: {} },
  cwPoll: UNSETTLED_POLL,
  boardPoll: createBoardPoll(),
  boardSelection: null,
  boardLossAnnouncement: null,
  terminals: [], // cockpit-hosted tmux sessions
  ended: [], // terminals that ended with their tmux server and can be resumed (lib/resume.js EndedTerminal)
  launchInfo: { root: "", default: null, launchers: [], shellAccess: true, claudeAttach: true, warnings: [] },
  launchRoot: "workspace",
  // The shortcuts in effect: whatever matches or shows a shortcut in the page reads this, not SHORTCUTS.
  shortcuts: SHORTCUTS,
  capturing: false, // the shortcut editor is recording a key: the key dispatcher stands aside
  menuPath: null, // tree path whose launcher menu is open (the tree highlights that row)
  serverFocus: null, // the server pane shown in the Servers drawer
};
