// Pane-scoped terminal readiness and last-row measurements shared by resize suites.
import assert from "node:assert/strict";
import { sleep, until } from "./flows.mjs";

const FILL = (marker) => `PS1=""; clear; for i in $(seq 1 200); do echo "line $i"; done; printf '${marker}'`;

/** @param {import("playwright-core").Locator} pane @param {string} marker */
export async function fillTerminal(pane, marker) {
  const input = pane.locator(".xterm-helper-textarea");
  await input.waitFor();
  assert.equal(
    await input.evaluate((node) => document.activeElement === node),
    true,
    "selected pane terminal owns keyboard focus",
  );
  await pane.page().keyboard.type(`${FILL(marker)}\n`);
  await until(
    `${marker} on selected pane's last row`,
    async () => (await pane.locator(".xterm-rows > div:last-child").textContent())?.includes(marker),
    15_000,
  );
}

/** @param {import("playwright-core").Locator} pane */
export async function settleTerminal(pane) {
  let previous = "";
  for (let i = 0; i < 40; i++) {
    const rect = await pane.locator(".xterm-screen").boundingBox();
    const now = `${rect?.height}x${rect?.width}`;
    if (now === previous) return;
    previous = now;
    await sleep(250);
  }
  assert.fail("terminal geometry never settled");
}

/** @param {import("playwright-core").Locator} pane */
export async function measureLastRow(pane) {
  return pane.evaluate((root) => {
    const host = /** @type {HTMLElement} */ (root.querySelector(".phost"));
    const term = /** @type {HTMLElement} */ (root.querySelector(".xterm"));
    const rows = [...root.querySelectorAll(".xterm-rows > div")];
    const last = /** @type {Element} */ (rows.at(-1));
    const hostStyle = getComputedStyle(host);
    const termStyle = getComputedStyle(term);
    return {
      lastRowBottom: last.getBoundingClientRect().bottom,
      innerBottom:
        host.getBoundingClientRect().bottom -
        (Number.parseFloat(hostStyle.borderBottomWidth) || 0) -
        (Number.parseFloat(hostStyle.paddingBottom) || 0) -
        (Number.parseFloat(termStyle.paddingBottom) || 0),
      hostBottom: host.getBoundingClientRect().bottom,
      lastRowText: last.textContent ?? "",
    };
  });
}
