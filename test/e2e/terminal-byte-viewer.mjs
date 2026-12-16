// Proves terminal input byte-for-byte using a raw `cat -vT` viewer.
import { sleep } from "./flows.mjs";
import { focusTerminal } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

export const screen = (/** @type {Cockpit} */ c, /** @type {string} */ session) =>
  c.tmux(["capture-pane", "-p", "-t", `=${session}:`]);
export const carets = (/** @type {string} */ text) => (text.match(/\^/g) ?? []).length;

let resends = 0;
export const resendCount = () => resends;

/**
 * Types `text` until terminal output matches `done`. A reset returns to the shell prompt; inside the
 * viewer, callers must use idempotent text because Ctrl+C would end raw mode.
 * @param {Cockpit} c
 * @param {string} session
 * @param {string} text
 * @param {RegExp} done
 * @param {{lead?: boolean, submit?: boolean, resetKeys?: string | null, suite?: string}} [options]
 */
export async function typeUntilSeen(
  c,
  session,
  text,
  done,
  { lead = false, submit = false, resetKeys = null, suite = "keyboard.e2e" } = {},
) {
  const deadline = Date.now() + 15_000;
  for (let attempt = 0; !done.test(screen(c, session)); attempt++) {
    if (Date.now() > deadline) throw new Error(`${text} never arrived; screen was:\n${screen(c, session)}`);
    if (attempt > 0) {
      const page = await c.page.evaluate(() => {
        const node = document.activeElement;
        return `activeElement=${node?.tagName}.${String(node?.className).slice(0, 40)} hasFocus=${document.hasFocus()}`;
      });
      console.error(
        `E2E-INPUT-RESEND test=${suite} session=${session} count=${++resends} attempt=${attempt} ${page}\n${screen(c, session)}`,
      );
    }
    await focusTerminal(c.page);
    if (attempt > 0 && resetKeys) await c.page.keyboard.press(resetKeys);
    if (lead) await c.page.keyboard.press("Enter");
    await c.page.keyboard.type(text);
    if (submit) await c.page.keyboard.press("Enter");
    const retryAt = Date.now() + 1500;
    while (Date.now() < retryAt && !done.test(screen(c, session))) await sleep(100);
  }
}

/**
 * Establishes a shell positive control, switches the PTY to raw mode and waits for its readiness marker.
 * @param {Cockpit} c
 * @param {string} session
 * @param {string} [suite]
 */
export async function startByteViewer(c, session, suite = "keyboard.e2e") {
  await typeUntilSeen(c, session, "echo shell-$((6 * 7))", /^shell-42$/m, {
    lead: true,
    submit: true,
    resetKeys: "Control+c",
    suite,
  });
  await typeUntilSeen(
    c,
    session,
    "stty raw -echo isig; printf 'viewer-%s\\r\\n' $((6 * 7)); (trap : INT; cat -vT); stty sane",
    /viewer-42/,
    {
      submit: true,
      resetKeys: "Control+c",
      suite,
    },
  );
  await typeUntilSeen(c, session, "ready-ok", /ready-ok/, { suite });
}
