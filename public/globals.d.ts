// xterm.js is loaded as UMD <script> tags (see index.html), so its classes are
// globals in the ES modules (which load after them). Describe them with the packages' own typings.
import type { FitAddon as XtermFitAddon } from "@xterm/addon-fit";
import type { WebglAddon as XtermWebglAddon } from "@xterm/addon-webgl";
import type { Terminal as XtermTerminal } from "@xterm/xterm";

// Window Controls Overlay API (Chromium/Electron): not in TypeScript's DOM lib. Only present when
// the window draws its own title bar area, hence optional on Navigator.
interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean;
  getTitlebarAreaRect(): DOMRect;
  addEventListener(type: "geometrychange", listener: (event: Event) => void): void;
}

// The Electron preload bridge (desktop-preload.cjs); absent in a plain browser.
interface CockpitDesktopBridge {
  popupMenu(menu: string, x: number, y: number): void;
  appAction(id: string): void;
}

declare global {
  interface Window {
    CockpitDesktop?: CockpitDesktopBridge;
  }
  interface Navigator {
    readonly windowControlsOverlay?: WindowControlsOverlay;
  }
  const Terminal: typeof XtermTerminal;
  const FitAddon: { FitAddon: typeof XtermFitAddon };
  const WebglAddon: { WebglAddon: typeof XtermWebglAddon };
}
