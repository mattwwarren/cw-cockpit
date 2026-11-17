// Terminals survive a reboot as resumable panes (UX-CONVENTIONS.md "Panes").
//
// Acceptance criteria:
//  - When the tmux server goes away under the open app (a shutdown stops it first), work terminals
//    stay in their tabs with a banner instead of closing, and the layout keeps them.
//  - After the app restarts with no tmux (a reboot), the saved layout comes back with those panes,
//    each saying it ended and offering to start it again; a Claude terminal offers to resume the
//    conversation.
//  - Pressing the banner starts the terminal again under the same session name: a Claude launcher
//    runs with `--resume <its session id>` (its worktree flag dropped) in the worktree the
//    conversation ran in, a shell launcher runs as configured, and the pane attaches to it.
//  - A resume that fails says why and offers to try again; trying again after the cause is fixed
//    works.
//  - A terminal resumed from somewhere else (another window) is attached by the next poll.
//  - The ended banners pass the axe scan.
// (A terminal exited by hand still closes its tab: test/e2e/terminal-exit.e2e.mjs.)

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, until, waitForPrompt } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const CONVERSATION = "00000000-0000-4000-8000-0000000000c1";
// Stands in for Claude Code: prints its arguments and directory, then waits. The server's own
// `claude agents` poll gets the default stub's refusal, so the agents source settles.
const FAKE_CLAUDE =
  '#!/bin/sh\nif [ "$1" = agents ]; then echo "claude: unavailable" >&2; exit 127; fi\n' +
  'echo "fake-claude args: $* in $(pwd)"\nexec sleep 600\n';
const FIXTURE = JSON.parse(readFileSync(new URL("../fixtures/claude_session_file.json", import.meta.url), "utf8"));

/** The cockpit's terminal sessions, by label. */
const terminals = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(async () => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
    const { getJson } = await import(new URL("core/api.js", base).href);
    const { terminals } = await getJson("/api/terminals");
    return Object.fromEntries(terminals.map((/** @type {any} */ t) => [t.label, t.name]));
  });

const banner = (/** @type {Cockpit} */ c, /** @type {string} */ label) =>
  c.page.locator(`.pane[aria-label="${label}"] .banner`);
const bannerText = async (/** @type {Cockpit} */ c, /** @type {string} */ label) =>
  (await banner(c, label).textContent()) ?? "";
/** Activates the tab holding `label` with Ctrl+<n> (its group may be folded, hiding its button). */
async function showTab(/** @type {Cockpit} */ c, /** @type {string} */ label) {
  const labels = await c.page.locator("#tabs .tab .tabmain").allTextContents();
  const index = labels.findIndex((text) => text.includes(label));
  assert.ok(index >= 0 && index < 8, `a tab for ${label} among ${labels.join(" | ")}`);
  await c.page.keyboard.press(`Control+${index + 1}`);
  await until(`the ${label} tab to be active`, async () =>
    ((await c.page.locator("#tabs .tab.active .tabmain").textContent()) ?? "").includes(label),
  );
}

test("terminals that ended with tmux come back resumable, and a Claude terminal resumes its conversation", async () => {
  const c = await launchCockpit({
    workspaceDirs: ["ws-a", "ws-b"],
    launchers: [
      { id: "sh", label: "Shell", command: ["sh"] },
      { id: "claude", label: "Claude", command: ["claude", "-w"] },
    ],
    stubs: { claude: FAKE_CLAUDE },
  });
  try {
    // A Claude terminal in ws-a (from the directory menu) and a shell in ws-b.
    const row = c.page.locator('#treelist .noderow[data-path="ws-a"]');
    await row.locator(".more").click();
    await c.page.getByRole("menuitem", { name: /^Claude/ }).click();
    await c.waitForTerminal(/fake-claude args: -w in /);
    await openShell(c, "ws-b");
    const before = await terminals(c);
    const claudeLabel = "Claude · ws-a";
    const shellLabel = "Shell · ws-b";
    assert.ok(before[claudeLabel] && before[shellLabel], `both terminals run: ${JSON.stringify(before)}`);

    // Claude Code records which conversation runs in which tmux session: here a `claude -w`
    // worktree under ws-a, with a live pid (this process).
    const worktree = join(c.root, "ws-a", ".claude", "worktrees", "wt");
    mkdirSync(worktree, { recursive: true });
    writeFileSync(
      join(c.claudeSessions, `${process.pid}.json`),
      JSON.stringify({
        ...FIXTURE,
        pid: process.pid,
        sessionId: CONVERSATION,
        cwd: worktree,
        tmux: `${before[claudeLabel]}:@1.%1`,
        startedAt: Date.now(),
      }),
    );
    await until(
      "the cockpit to record the conversation",
      async () => {
        try {
          return readFileSync(c.sessionRecords, "utf8").includes(CONVERSATION);
        } catch {
          return false;
        }
      },
      20_000,
    );

    // The tmux server goes away under the open app: both panes stay, with a banner.
    c.tmux(["kill-server"]);
    await until("the shell pane to say it ended", async () =>
      /Start it again here/.test(await bannerText(c, shellLabel)),
    );
    assert.equal(await c.page.locator("#tabs .tab").count(), 2, "no tab closed");
    await showTab(c, claudeLabel);
    await until("the Claude pane to offer the conversation", async () =>
      /Resume the conversation/.test(await bannerText(c, claudeLabel)),
    );

    // A reboot: the app starts again with no tmux at all. The layout comes back, resumable.
    await c.page.reload();
    await until("the two tabs to be restored", async () => (await c.page.locator("#tabs .tab").count()) === 2);
    await showTab(c, claudeLabel);
    await until("the restored Claude pane to offer the conversation", async () =>
      /Resume the conversation/.test(await bannerText(c, claudeLabel)),
    );
    await c.shot("ended-claude");
    await assertAccessible(c.page, "ended-panes");

    // A resume that cannot work (its launcher was removed from the config) says why...
    const config = readFileSync(c.configPath, "utf8");
    const withoutClaude = JSON.parse(config);
    withoutClaude.launchers = withoutClaude.launchers.filter((/** @type {any} */ l) => l.id !== "claude");
    writeFileSync(c.configPath, JSON.stringify(withoutClaude));
    await banner(c, claudeLabel).click();
    await until("the failure to be shown", async () =>
      /Could not start it again: launcher "claude" is no longer configured\. Tap to try again\./.test(
        await bannerText(c, claudeLabel),
      ),
    );
    await c.shot("resume-failed");
    // ...and once fixed, trying again resumes: same name, the conversation's id, in its worktree.
    writeFileSync(c.configPath, config);
    await banner(c, claudeLabel).click();
    const screen = await c.waitForTerminal(new RegExp(`fake-claude args: --resume ${CONVERSATION} in /`));
    // The path wraps at the terminal's width: compare with the line breaks taken out.
    assert.ok(screen.replace(/\n/g, "").includes(`in ${worktree}`), `resumed in the worktree: ${screen}`);
    await until("the Claude pane to attach", async () => !(await banner(c, claudeLabel).isVisible()));

    // The shell is resumed from somewhere else (another window): the next poll attaches its pane.
    await c.page.evaluate(async (name) => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { postJson } = await import(new URL("core/api.js", base).href);
      await postJson("/api/terminals/resume", { name });
    }, before[shellLabel]);
    await showTab(c, shellLabel);
    await until("the shell pane to attach", async () => !(await banner(c, shellLabel).isVisible()), 15_000);
    await waitForPrompt(c);
    await c.shot("resumed-shell");
    assert.deepEqual(await terminals(c), before, "both run again under their old names and labels");
  } finally {
    await c.close();
  }
});
