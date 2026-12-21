// cw cockpit: `claude agents --json` (liveness) joined with the cw feed
// (/api/cw: ticket, stage, lane, PR state, client attention). Background
// sessions attach in xterm.js; terminal-owned ones are view-only.
//
// This file only wires the feature modules together. Layering: lib/ <- core/ <- features/ <- app.js.
import { q } from "./core/api.js";
import { xtermCssLink } from "./core/dom.js";
import { loadMonoFont } from "./core/fonts.js";
import { initInputModality } from "./core/input-modality.js";
import { initBoard } from "./features/board.js";
import { initDesktopActions } from "./features/desktop-actions.js";
import { initDesktopChrome } from "./features/desktop-chrome.js";
import { initExitRequest } from "./features/exit-request.js";
import { initKeepAwake } from "./features/keep-awake.js";
import { initKeybar } from "./features/keybar.js";
import { initKeyboard } from "./features/keyboard.js";
import { initMenu } from "./features/menu.js";
import { initMoveMenu } from "./features/move-menu.js";
import { initNotes } from "./features/notes.js";
import { initPaneDrag } from "./features/pane-drag.js";
import { startPolling } from "./features/polling.js";
import { initPreview } from "./features/preview.js";
import { initRail } from "./features/rail.js";
import { initResume } from "./features/resume.js";
import { initServers } from "./features/servers.js";
import { initTabClose } from "./features/tab-close.js";
import { initTabOverflow } from "./features/tab-overflow.js";
import { initTabRename } from "./features/tab-rename.js";
import { initTheme } from "./features/theme.js";
import { initTree } from "./features/tree.js";

initDesktopChrome();
initTheme();
initKeepAwake();

// Before any pane exists: xterm measures its cell from the font it finds at that moment.
await loadMonoFont();

// xterm stylesheet is token-gated like everything else, so link it with the token.
if (xtermCssLink instanceof HTMLLinkElement) xtermCssLink.href = `/vendor/xterm.css?${q}`;

initRail();
initKeybar();
initMenu();
initMoveMenu();
initPreview();
initNotes();
initBoard();
initResume();
initPaneDrag();
initServers();
initDesktopActions();
initExitRequest();
initKeyboard();
initInputModality();
initTabOverflow();
initTabClose();
initTabRename();
initTree();
startPolling();
