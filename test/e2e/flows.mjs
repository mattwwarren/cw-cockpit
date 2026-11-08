// Small user-level flows shared by e2e suites: waiting, and opening a shell tab in a workspace.

export const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @typedef {Awaited<ReturnType<typeof import("./harness.mjs").launchCockpit>>} Cockpit */

/** Polls until `check` returns a truthy value (or throws on timeout with `what`). */
export async function until(
  /** @type {string | (() => string)} */ what,
  /** @type {() => unknown | Promise<unknown>} */ check,
  ms = 10_000,
) {
  const deadline = Date.now() + ms;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${typeof what === "function" ? what() : what}`);
    await sleep(100);
  }
}

/** Opens a shell in the workspace directory `dir` (double-click its tree row) and waits for its tab. */
export async function openShell(/** @type {Cockpit} */ c, /** @type {string} */ dir) {
  const before = await c.page.locator("#tabs .tab").count();
  await c.page.locator("#treelist .noderow", { hasText: dir }).locator(".node").dblclick();
  await until(`tab for ${dir}`, async () => (await c.page.locator("#tabs .tab").count()) > before);
  await c.page.locator(".tabview.active .pane.focused .xterm").first().waitFor();
}
