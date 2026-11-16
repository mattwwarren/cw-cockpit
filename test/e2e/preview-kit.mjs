// Helpers for the preview e2e files, on top of flows.mjs, pane-kit.mjs and terminal-cells-kit.mjs.
// Defines only what is preview-specific: opening a preview by its page event, the frame, and
// writing a workspace file. Every other helper is imported from the shared kits.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { until } from "./flows.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

export const FRAME = ".tabview.active .preview-frame";

/**
 * Opens a preview of an absolute path by dispatching the page event a Ctrl-click dispatches.
 * `source` is null, so the preview gets a tab of its own (the terminal-beside path is in preview-links).
 * @param {Cockpit} c
 * @param {string} path
 */
export async function openPreviewPage(c, path) {
  await c.page.evaluate(
    (p) => window.dispatchEvent(new CustomEvent("cockpit:preview-open", { detail: { path: p, source: null } })),
    path,
  );
  await c.page.locator(FRAME).waitFor();
}

/** The preview's document, for reads and clicks inside it. @param {Cockpit} c */
export const previewFrame = (c) => c.page.frameLocator(FRAME);

/** Writes a workspace file (creating its directory), relative to the workspace root. @param {Cockpit} c */
export function writeWorkspaceFile(c, rel, content) {
  const target = join(c.root, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  return target;
}

/** Waits until the frame's body text contains `text`. @param {Cockpit} c @param {string} text */
export async function untilFrameShows(c, text) {
  await until(`the preview to show ${text}`, async () =>
    (await previewFrame(c).locator("body").textContent())?.includes(text),
  );
}
