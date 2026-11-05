// xterm.js is loaded as UMD <script> tags (see index.html), so its classes are
// globals in app.js. Describe them with the packages' own typings.
import type { FitAddon as XtermFitAddon } from "@xterm/addon-fit";
import type { WebglAddon as XtermWebglAddon } from "@xterm/addon-webgl";
import type { Terminal as XtermTerminal } from "@xterm/xterm";

declare global {
  const Terminal: typeof XtermTerminal;
  const FitAddon: { FitAddon: typeof XtermFitAddon };
  const WebglAddon: { WebglAddon: typeof XtermWebglAddon };
}
