// The window's single, movable Squad board pane.
import { el, paneButton } from "../core/dom.js";
import { registerPaneKind } from "../core/pane-kinds.js";
import { state } from "../core/state.js";
import { boardStatus, listClients, listRows, waiting as waitingFor } from "../lib/board/list.js";
import { createBoardStep } from "../lib/board/step.js";
import {
  AGENTS_POLLED_EVENT,
  CW_BOARD_POLLED_EVENT,
  LAYOUT_RESTORED_EVENT,
  SHOW_SQUAD_BOARD_EVENT,
} from "../lib/events.js";
import { KIND_BOARD } from "../lib/kinds.js";
import { paneKey } from "../lib/layout.js";
import { renderBoardList } from "./board-list.js";
import { wireSplitButton } from "./launch.js";
import { focusPane, removePane } from "./panes.js";
import { activateTab, createTab } from "./tabs.js";

const BOARD_ID = "main";
let pane;
let pendingShow = false;
let boardStep = null;
let boardFrame = null;
let lastBoardOrdinal = 0;
let boardTick = null;

function acceptBoardPoll() {
  const poll = state.boardPoll;
  if (!poll || !Number.isSafeInteger(poll.requestOrdinal) || poll.requestOrdinal <= lastBoardOrdinal) return;
  if (poll.latest?.board && poll.latest.requestOrdinal === poll.requestOrdinal) {
    const tick = poll.latest.board.tickSeconds;
    if (tick !== boardTick) {
      boardTick = tick;
      boardStep = createBoardStep({ now: () => performance.now() / 1000, tickSeconds: tick });
    }
    boardFrame = boardStep.advance({ requestOrdinal: poll.requestOrdinal, board: poll.latest.board }).frame;
  } else if (boardStep) {
    boardFrame = boardStep.advance({
      requestOrdinal: poll.requestOrdinal,
      transportError: poll.error ?? "cw unavailable",
    }).frame;
  }
  lastBoardOrdinal = poll.requestOrdinal;
}

function createReservation() {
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
  const key = paneKey(KIND_BOARD, BOARD_ID);
  const result = {
    key,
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
    selected: state.boardSelection,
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
      const base = state.boardProjection?.latest ?? null;
      if (!base) return null;
      const grouped = new Map();
      for (const gate of listClients(state.boardProjection)) grouped.set(gate.name, { ...gate, tickets: [] });
      for (const entry of listRows(state.boardProjection)) {
        const name = entry.ticket.client;
        if (!grouped.has(name))
          grouped.set(name, {
            name,
            attention: "fine",
            laneCap: false,
            tag: null,
            detail: [],
            stale: entry.stale,
            tickets: [],
          });
        grouped.get(name).tickets.push({ ...entry.ticket, _stale: entry.stale, _roles: entry.roles });
      }
      return { ...base, clients: [...grouped.values()], _rows: listRows(state.boardProjection) };
    },
    getOutcome: () =>
      state.boardPoll?.outcome ??
      (state.boardPoll
        ? {
            status: state.boardPoll.status,
            requestOrdinal: state.boardPoll.requestOrdinal,
            error: state.boardPoll.error,
          }
        : null),
    waiting: (key) => {
      const outcome = state.boardPoll;
      const frame = boardFrame;
      if (
        frame?.connection !== "connected" ||
        outcome?.status !== "success" ||
        outcome.requestOrdinal !== lastBoardOrdinal
      )
        return "Unavailable";
      return waitingFor(frame, key);
    },
    role: (observation, current, historical) => {
      const latest = state.boardPoll?.latest;
      const source =
        observation?.value &&
        state.boardPoll?.status === "success" &&
        state.boardPoll.requestOrdinal === latest?.requestOrdinal &&
        latest?.board?.roster?.state === "paired" &&
        latest.board.roster.stale === false &&
        observation.ordinal === latest.requestOrdinal &&
        observation.generation === latest.board.instanceId &&
        latest.board.sources?.sessions?.ok === true &&
        latest.board.sources.sessions.stale === false
          ? observation.value
          : null;
      const value = source ?? (observation ? observation.value : (current ?? historical));
      return value ? `${source ? "Current" : "Last known"}: ${value.label} (${value.cwSessionId})` : "Unavailable";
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
      if (state.agentPoll?.status === "failure") messages.push(`daemon agents unavailable: ${state.agentPoll.error}`);
      return messages.join(" · ");
    },
    focusContent: () => {
      const selected = result.selected ? result.rowNodes.get(result.selected)?.button : null;
      (selected ?? title).focus();
    },
    dispose() {
      result.closed = true;
      state.boardSelection = result.selected;
      window.removeEventListener(CW_BOARD_POLLED_EVENT, update);
      window.removeEventListener(AGENTS_POLLED_EVENT, updateAgents);
      root.removeEventListener("focusin", ownFocus, true);
      root.removeEventListener("pointerdown", ownFocus, true);
      result.rowNodes.clear();
      state.panes.delete(key);
      boardStep = null;
      boardFrame = null;
      lastBoardOrdinal = 0;
      boardTick = null;
    },
  };
  result.node.pane = result;
  const ownFocus = () => {
    if (!result.closed && result.tab) focusPane(result, false);
  };
  const update = () => {
    acceptBoardPoll();
    if (state.boardLossAnnouncement) {
      result.live.textContent = state.boardLossAnnouncement;
      state.boardLossAnnouncement = null;
    }
    renderBoardList(result);
  };
  const updateAgents = () => renderBoardList(result);
  root.addEventListener("focusin", ownFocus, true);
  root.addEventListener("pointerdown", ownFocus, true);
  wireSplitButton(splitRight, result, "row");
  wireSplitButton(splitDown, result, "col");
  close.addEventListener("click", () => removePane(result));
  state.panes.set(key, result);
  window.addEventListener(CW_BOARD_POLLED_EVENT, update);
  window.addEventListener(AGENTS_POLLED_EVENT, updateAgents);
  if (state.boardLossAnnouncement) {
    live.textContent = state.boardLossAnnouncement;
    state.boardLossAnnouncement = null;
  }
  renderBoardList(result);
  return result;
}

function reveal() {
  if (state.restored === false) {
    pendingShow = true;
    return;
  }
  if (!pane || pane.closed) pane = createReservation();
  pane.dir = state.launchInfo.root;
  if (!pane.tab) pane.tab = createTab(pane.node, pane);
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
    if (pendingShow) {
      pendingShow = false;
      reveal();
    }
  });
}

export function showSquadBoard() {
  reveal();
}
