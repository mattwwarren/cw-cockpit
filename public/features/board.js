// The window's single, movable Squad board pane.
import { el, paneButton } from "../core/dom.js";
import { registerPaneKind } from "../core/pane-kinds.js";
import { state } from "../core/state.js";
import {
  boardStatus,
  clientStatusIsFresh,
  isAuthoritativeBoard,
  isGateRowKey,
  listClients,
  listRows,
  projectListRows,
  waiting as waitingFor,
} from "../lib/board/list.js";
import { SCENE_TARGET } from "../lib/board/scene.js";
import { createBoardStep } from "../lib/board/step.js";
import {
  AGENTS_POLLED_EVENT,
  BOARD_SELECT_EVENT,
  BOARD_SELECTION_CHANGED_EVENT,
  CW_BOARD_POLLED_EVENT,
  LAYOUT_RESTORED_EVENT,
  SHOW_SQUAD_BOARD_EVENT,
  WORK_TAB_ACTIVATED_EVENT,
  WORK_TAB_DEACTIVATED_EVENT,
} from "../lib/events.js";
import { BOARD_ID, KIND_BOARD, POLL_STATUS } from "../lib/kinds.js";
import { BOARD_KEY } from "../lib/layout.js";
import { createBoardInspection } from "./board-inspection.js";
import { renderBoardList } from "./board-list.js";
import { initBoardNavigation } from "./board-navigation.js";
import { mountBoardScene } from "./board-scene.js";
import { wireSplitButton } from "./launch.js";
import { focusPane, removePane } from "./panes.js";
import { activateTab, createTab } from "./tabs.js";

let pane;
let pendingShow = false;

function createReservation() {
  let started = false;
  const now = () => performance.now() / 1000;
  let boardStep;
  let boardFrame;
  let lastBoardOrdinal = 0;
  let boardTick;
  let snapshot = null;
  let list = new Map();
  let scene = null;
  let navigation = null;
  let dirty = true;
  let loss = null;
  let recoveryFocus = null;

  function acceptAdvance(advance) {
    boardFrame = advance.frame;
    scene?.advance(advance);
  }

  function acceptBoardPoll() {
    const { outcome, latest } = state.boardPoll;
    const tick = latest?.tickSeconds ?? 30;
    const awaiting = outcome.status === POLL_STATUS.UNSETTLED;
    if (tick !== boardTick || awaiting) {
      boardTick = tick;
      boardStep = createBoardStep({ now, tickSeconds: tick });
      boardFrame = boardStep.sample();
      // Keep the retained list, but never replay its old board as a fresh scene across a delivery gap.
      lastBoardOrdinal = awaiting ? (latest?.requestOrdinal ?? 0) : 0;
    }
    if (latest?.requestOrdinal > lastBoardOrdinal) {
      lastBoardOrdinal = latest.requestOrdinal;
      acceptAdvance(boardStep.advance({ requestOrdinal: lastBoardOrdinal, board: latest.board }));
    }
    if (outcome.status === POLL_STATUS.FAILURE && outcome.requestOrdinal > lastBoardOrdinal) {
      lastBoardOrdinal = outcome.requestOrdinal;
      acceptAdvance(boardStep.advance({ requestOrdinal: lastBoardOrdinal, transportError: outcome.error }));
    }
    const poll = state.boardPoll;
    snapshot = latest
      ? {
          ...latest.board,
          _gates: listClients(poll),
          _gateDefaultsAvailable: clientStatusIsFresh(poll),
          _rows: listRows(poll),
        }
      : null;
    list = projectListRows(snapshot?._rows, snapshot?._gates);
    if (
      result.selected &&
      !list.has(result.selected) &&
      (isGateRowKey(result.selected) || isAuthoritativeBoard(snapshot, outcome))
    ) {
      const ticket =
        poll.departed.find((row) => row.key === result.selected) ?? result.rowNodes.get(result.selected)?.ticket;
      loss = {
        key: result.selected,
        order: result.visibleOrder ?? [],
        text: ticket ? `Ticket ${ticket.ticketId} for ${ticket.client} is no longer on the board.` : "",
        hidden: !scene?.isVisible(),
      };
      result.selected = null;
      result.setSelection(null);
      window.dispatchEvent(new Event(BOARD_SELECTION_CHANGED_EVENT));
    }
  }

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
  // The canvas fills the pane, so the body scrolls even when no ticket button is inside it to focus.
  body.tabIndex = 0;
  body.setAttribute("role", "region");
  body.setAttribute("aria-label", "Squad board contents");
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
  const canvas = el("canvas", "board-canvas");
  canvas.setAttribute("aria-hidden", "true");
  const inspectionRoot = el("div", "board-inspection");
  const inspection = createBoardInspection(inspectionRoot, pick);
  body.append(banner, sourceStatus, canvas, inspectionRoot, rows, inspection.legends, live);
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
    getSnapshot: () => snapshot,
    hasRow: (key) => list.has(key),
    invalidate: invalidateList,
    actionStatus: new Map(),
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
    focusContent() {
      scene?.checkVisibility();
      const selected = result.rowNodes.get(result.selected ?? recoveryFocus)?.button;
      recoveryFocus = null;
      (selected ?? title).focus();
    },
    start() {
      if (started || result.closed || !result.tab) return;
      started = true;
      result.selected = state.boardSelection;
      navigation = initBoardNavigation(result);
      scene = mountBoardScene(canvas, {
        now,
        sample: () => boardStep?.sample(),
        snapshot: result.getSnapshot,
        canShow: () => !result.closed && state.activeTab === result.tab && !document.hidden,
        refresh: flushList,
        target: (target) => (target.kind === SCENE_TARGET.BODY ? pick(target.key) : inspection.show(target)),
        legends: inspection.showLegends,
      });
      acceptBoardPoll();
      window.addEventListener(CW_BOARD_POLLED_EVENT, update);
      window.addEventListener(AGENTS_POLLED_EVENT, updateAgents);
      window.addEventListener(WORK_TAB_ACTIVATED_EVENT, onTabVisibility);
      window.addEventListener(WORK_TAB_DEACTIVATED_EVENT, onTabVisibility);
      document.addEventListener("visibilitychange", onVisibility);
      root.addEventListener("focusin", ownFocus, true);
      root.addEventListener("pointerdown", ownFocus, true);
      scene.checkVisibility();
    },
    dispose() {
      if (!started) return;
      started = false;
      window.removeEventListener(CW_BOARD_POLLED_EVENT, update);
      window.removeEventListener(AGENTS_POLLED_EVENT, updateAgents);
      window.removeEventListener(WORK_TAB_ACTIVATED_EVENT, onTabVisibility);
      window.removeEventListener(WORK_TAB_DEACTIVATED_EVENT, onTabVisibility);
      document.removeEventListener("visibilitychange", onVisibility);
      root.removeEventListener("focusin", ownFocus, true);
      root.removeEventListener("pointerdown", ownFocus, true);
      result.rowNodes.clear();
      result.actionStatus.clear();
      scene.dispose();
      navigation.dispose();
      boardStep = null;
      boardFrame = null;
    },
  };
  result.node.pane = result;
  const ownFocus = () => {
    if (!result.closed && result.tab) focusPane(result, false);
  };

  function pick(key) {
    if (!scene?.isVisible() || !list.has(key)) return;
    if (result.selected !== key)
      window.dispatchEvent(new CustomEvent(BOARD_SELECT_EVENT, { detail: { pane: result, key } }));
    const button = result.rowNodes.get(key)?.button;
    button?.focus({ preventScroll: true, focusVisible: true });
    button?.scrollIntoView({ block: "nearest" });
  }
  function flushList() {
    if (!dirty) return;
    dirty = false;
    renderBoardList(result, list, () => inspection.update(boardFrame, snapshot));
    if (loss?.hidden) {
      recoveryFocus = loss.order.slice(loss.order.indexOf(loss.key) + 1).find((key) => result.rowNodes.has(key));
    }
    const notice = loss?.text || state.boardLossAnnouncement;
    if (notice) {
      result.live.textContent = notice;
      state.boardLossAnnouncement = null;
    } else if (result.actionNotice !== undefined) {
      result.live.textContent = result.actionNotice;
    }
    loss = null;
    result.actionNotice = undefined;
  }
  function invalidateList() {
    dirty = true;
    if (scene?.isVisible() && result.tab === state.activeTab && !document.hidden) flushList();
  }
  function onVisibility() {
    scene?.checkVisibility();
  }
  function onTabVisibility(event) {
    if (event.detail?.tab === result.tab) onVisibility();
  }
  const update = () => {
    if (state.boardPoll.outcome.status !== POLL_STATUS.UNSETTLED) navigation.observeBoard();
    acceptBoardPoll();
    invalidateList();
    scene.invalidate();
  };
  const updateAgents = () => {
    navigation.observeAgents();
    invalidateList();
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
  registerPaneKind(KIND_BOARD, {
    restore(spec) {
      if (spec.id !== BOARD_ID || (pane && !pane.closed)) return null;
      pane = createReservation();
      pane.dir = state.launchInfo.root;
      return pane;
    },
    sourceDecided: () => true,
  });
  window.addEventListener(SHOW_SQUAD_BOARD_EVENT, reveal);
  window.addEventListener(LAYOUT_RESTORED_EVENT, () => {
    pane?.start();
    if (pendingShow) {
      pendingShow = false;
      reveal();
    }
  });
}

export function showSquadBoard() {
  reveal();
}
