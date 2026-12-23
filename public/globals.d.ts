// xterm.js is loaded as UMD <script> tags (see index.html), so its classes are
// globals in the ES modules (which load after them). Describe them with the packages' own typings.
import type { FitAddon as XtermFitAddon } from "@xterm/addon-fit";
import type { WebLinksAddon as XtermWebLinksAddon } from "@xterm/addon-web-links";
import type { WebglAddon as XtermWebglAddon } from "@xterm/addon-webgl";
import type { Terminal as XtermTerminal } from "@xterm/xterm";

// The Electron preload bridge (desktop-preload.cjs); absent in a plain browser.
interface CockpitDesktopBridge {
  popupMenu(menu: string, x: number, y: number): void;
  appAction(id: string): void;
  windowAction(action: "minimize" | "toggle-maximize" | "close"): void;
  onCloseRequest(cb: (id: number) => void): void;
  closeReply(id: number, state: "clear" | "asking" | "discard" | "keep"): void;
  setTheme(theme: "system" | "light" | "dark"): void;
  setKeepAwake(hold: boolean): void;
  setCaptureActive(active: boolean): void;
  onWindowState(cb: (state: { maximized: boolean }) => void): void;
}

declare global {
  interface Window {
    CockpitDesktop?: CockpitDesktopBridge;
  }
  const Terminal: typeof XtermTerminal;
  const FitAddon: { FitAddon: typeof XtermFitAddon };
  const WebglAddon: { WebglAddon: typeof XtermWebglAddon };
  const WebLinksAddon: { WebLinksAddon: typeof XtermWebLinksAddon };
}
