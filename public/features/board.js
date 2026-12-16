// The window's single, movable Squad board pane.
import { el, paneButton } from "../core/dom.js";
import { registerPaneKind } from "../core/pane-kinds.js";
import { state } from "../core/state.js";
import { boardStatus, clientStatusIsFresh, listClients, listRows, waiting as waitingFor } from "../lib/board/list.js";
import { createBoardStep } from "../lib/board/step.js";
import {
  AGENTS_POLLED_EVENT,
  CW_BOARD_POLLED_EVENT,
  LAYOUT_RESTORED_EVENT,
  SHOW_SQUAD_BOARD_EVENT,
} from "../lib/events.js";
import { BOARD_ID, KIND_BOARD, POLL_STATUS } from "../lib/kinds.js";
import { BOARD_KEY } from "../lib/layout.js";
import { renderBoardList } from "./board-list.js";
import { initBoardNavigation } from "./board-navigation.js";
import { wireSplitButton } from "./launch.js";
import { focusPane, removePane } from "./panes.js";
import { activateTab, createTab } from "./tabs.js";

let pane;
let pendingShow = false;

function createReservation() {
  let started = false;
  let boardStep = null;
  let boardFrame = null;
  let lastBoardOrdinal = 0;
  let boardTick = null;

  const configureStep = (tick) => {
    if (tick == null || tick === boardTick) return;
    boardTick = tick;
    boardStep = createBoardStep({ now: () => performance.now() / 1000, tickSeconds: tick });
  };
  const acceptBoardPoll = () => {
    const { outcome, latest } = state.boardPoll;
    const { requestOrdinal, error, status } = outcome;
    if (requestOrdinal === null || requestOrdinal <= lastBoardOrdinal) return;
    configureStep(latest?.tickSeconds);
    if (boardStep)
      boardFrame = boardStep.advance(
        status === POLL_STATUS.SUCCESS
          ? { requestOrdinal, board: latest.board }
          : { requestOrdinal, transportError: error },
      ).frame;
    lastBoardOrdinal = requestOrdinal;
  };

  const root = el("section", "pane squad-board");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Squad board");
  const head = el("header", "phead");
  const dot = el("span", "dot");
  const title = el("h2", "plabel", "Squad board");
  title.tabIndex = -1;
  const move = paneButton("movebtn", "pane actions", "Pane actions", "⋯");
  move.setAttribute("aria-haspopup", "menu");
  const splitRight = paneButton("splitbtn", "split right", "Split right: new terminal at the workspace root", "↔");
  const splitDown = paneButton("splitbtn", "split down", "Split down: new terminal at the workspace root", "↕");
  const close = paneButton("iconbtn-close pclose", "Close Squad board", "Close Squad board", "×");
  head.append(dot, title, move, splitRight, splitDown, close);
  const body = el("div", "pbody board-body");
  const banner = el("p", "board-banner");
  banner.setAttribute("role", "status");
  banner.hidden = true;
  const sourceStatus = el("p", "board-source-status");
  sourceStatus.setAttribute("role", "status");
  sourceStatus.hidden = true;
  const rows = el("ul", "board-list");
  rows.setAttribute("aria-label", "Active tickets");
  const live = el("p", "sr-only");
  live.setAttribute("aria-live", "polite");
  body.append(banner, sourceStatus, rows, live);
  root.append(head, body);
  const result = {
    key: BOARD_KEY,
    kind: KIND_BOARD,
    sid: BOARD_ID,
    label: "Squad board",
    dir: state.launchInfo.root,
    el: root,
    dot,
    labelEl: title,
    node: { type: "leaf", pane: null, el: root, parent: null },
    tab: null,
    mounted: false,
    closed: false,
    selected: null,
    rows,
    rowNodes: new Map(),
    banner,
    sourceStatus,
    heading: title,
    live,
    body,
    setSelection: (value) => {
      state.boardSelection = value;
    },
    getSnapshot: () => {
      const poll = state.boardPoll;
      if (!poll.latest) return null;
      return {
        ...poll.latest.board,
        _gates: listClients(poll),
        _gateDefaultsAvailable: clientStatusIsFresh(poll),
        _rows: listRows(poll),
      };
    },
    getOutcome: () => state.boardPoll.outcome,
    waiting: (key) => {
      const { outcome } = state.boardPoll;
      if (outcome.status !== POLL_STATUS.SUCCESS || outcome.requestOrdinal !== lastBoardOrdinal) return "Unavailable";
      return waitingFor(boardFrame, key);
    },
    role: (observation) => {
      const { outcome } = state.boardPoll;
      const value = observation?.value;
      const current = outcome.status === POLL_STATUS.SUCCESS && observation?.ordinal === outcome.requestOrdinal;
      return value ? `${current ? "Current" : "Last known"}: ${value.label} (${value.cwSessionId})` : "Unavailable";
    },
    statusText: (snapshot, outcome) => boardStatus(snapshot, outcome, snapshot?._rows ?? []),
    sourceText: (snapshot) => {
      const messages = [];
      for (const [name, label] of [
        ["status", "Client status"],
        ["sessions", "cw sessions"],
      ]) {
        const source = snapshot?.sources?.[name];
        if (source?.ok === false) messages.push(`${label} unavailable${source.error ? `: ${source.error}` : ""}`);
        else if (source?.stale === true) messages.push(`${label} stale`);
      }
      if (state.agentPoll.status === POLL_STATUS.FAILURE)
        messages.push(`daemon agents unavailable: ${state.agentPoll.error}`);
      return messages.join(" · ");
    },
    focusContent: () => {
      const selected = result.selected ? result.rowNodes.get(result.selected)?.button : null;
      (selected ?? title).focus();
    },
    start() {
      if (started || result.closed || !result.tab) return;
      started = true;
      result.selected = state.boardSelection;
      const { outcome, latest } = state.boardPoll;
      configureStep(latest?.tickSeconds);
      if (outcome.status === POLL_STATUS.FAILURE) acceptBoardPoll();
      window.addEventListener(CW_BOARD_POLLED_EVENT, update);
      window.addEventListener(AGENTS_POLLED_EVENT, updateAgents);
      root.addEventListener("focusin", ownFocus, true);
      root.addEventListener("pointerdown", ownFocus, true);
      updateNotice();
      renderBoardList(result);
    },
    dispose() {
      if (!started) return;
      window.removeEventListener(CW_BOARD_POLLED_EVENT, update);
      window.removeEventListener(AGENTS_POLLED_EVENT, updateAgents);
      root.removeEventListener("focusin", ownFocus, true);
      root.removeEventListener("pointerdown", ownFocus, true);
      result.rowNodes.clear();
      navigation.dispose();
      boardStep = null;
      boardFrame = null;
    },
  };
  result.node.pane = result;
  const navigation = initBoardNavigation(result);
  const ownFocus = () => {
    if (!result.closed && result.tab) focusPane(result, false);
  };
  const updateNotice = () => {
    if (state.boardLossAnnouncement) {
      result.live.textContent = state.boardLossAnnouncement;
      state.boardLossAnnouncement = null;
    }
  };
  const update = () => {
    if (result.closed) return;
    navigation.observeBoard();
    acceptBoardPoll();
    updateNotice();
    renderBoardList(result);
  };
  const updateAgents = () => {
    navigation.observeAgents();
    renderBoardList(result);
  };
  wireSplitButton(splitRight, result, "row");
  wireSplitButton(splitDown, result, "col");
  close.addEventListener("click", () => removePane(result));
  state.panes.set(BOARD_KEY, result);
  return result;
}

function reveal() {
  if (state.restored === false) {
    pendingShow = true;
    return;
  }
  if (!pane || pane.closed) pane = createReservation();
  pane.dir = state.launchInfo.root;
  if (!pane.tab) {
    createTab(pane.node, pane);
    pane.start();
  }
  focusPane(pane, false);
  activateTab(pane.tab);
}

export function initBoard() {
  pane = createReservation();
  registerPaneKind(KIND_BOARD, {
    restore(spec) {
      if (spec.id !== BOARD_ID || pane.closed || pane.tab) return null;
      pane.dir = state.launchInfo.root;
      return pane;
    },
    sourceDecided: () => true,
  });
  window.addEventListener(SHOW_SQUAD_BOARD_EVENT, reveal);
  window.addEventListener(LAYOUT_RESTORED_EVENT, () => {
    pane.start();
    if (pendingShow) {
      pendingShow = false;
      reveal();
    }
  });
}

export function showSquadBoard() {
  reveal();
}
