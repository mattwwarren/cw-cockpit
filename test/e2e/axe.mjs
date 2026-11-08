// Accessibility gate for the e2e suite: runs axe-core in the page and fails on serious/critical
// WCAG 2.x A/AA violations that are not recorded in axe-allowlist.json.
//
// The allowlist records problems that already existed when the scan was added, so the suite can be
// green while each one stays visible. It is a shrink-only ratchet (scripts/check-ratchets.mjs): fix
// the problem and delete the entry; entries cannot be added. An entry that no longer occurs fails
// the scan so the list cannot rot.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { allowKey } from "../../scripts/lib/axe-allowlist.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ALLOWLIST_PATH = join(HERE, "axe-allowlist.json");
const AXE_PATH = join(HERE, "..", "..", "node_modules", "axe-core", "axe.min.js");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const BLOCKING = new Set(["serious", "critical"]);
const TARGETS_SHOWN = 3;

/** A node's selector as one stable string (axe nests arrays for iframes and shadow roots). */
const targetOf = (/** @type {unknown[]} */ target) => target.flat(Infinity).join(" >> ");

/**
 * Fails when the page has serious or critical accessibility violations that are not allowlisted,
 * or when an allowlist entry for this label no longer occurs.
 * @param {import("playwright-core").Page} page
 * @param {string} label  names the screen being scanned (e.g. "main", "config-editor"); allowlist entries are per label
 * @param {{ within?: string }} [scope]  a CSS selector to scan only that part of the page (a surface under change)
 */
export async function assertAccessible(page, label, { within = "" } = {}) {
  await page.addScriptTag({ path: AXE_PATH });
  /** @type {{id: string, impact: string | null, help: string, nodes: {target: unknown[]}[]}[]} */
  const violations = await page.evaluate(
    async ([tags, selector]) => {
      const context = selector ? document.querySelector(selector) : document;
      if (!context) throw new Error(`axe scope ${selector} matches nothing`);
      const result = await /** @type {any} */ (window).axe.run(context, { runOnly: tags });
      return result.violations;
    },
    /** @type {const} */ ([TAGS, within]),
  );

  /** @type {import("../../scripts/lib/axe-allowlist.mjs").AllowEntry[]} */
  const allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8"));
  const mine = allowlist.filter((entry) => entry.label === label);
  const allowed = new Set(mine.map(allowKey));

  const seen = new Set();
  const failures = [];
  for (const violation of violations.filter((v) => BLOCKING.has(v.impact ?? ""))) {
    const unlisted = [];
    for (const node of violation.nodes) {
      const key = allowKey({ label, id: violation.id, target: targetOf(node.target) });
      seen.add(key);
      if (!allowed.has(key)) unlisted.push(targetOf(node.target));
    }
    if (unlisted.length > 0) {
      const shown = unlisted.slice(0, TARGETS_SHOWN).join("\n      ");
      const more = unlisted.length > TARGETS_SHOWN ? `\n      (+${unlisted.length - TARGETS_SHOWN} more)` : "";
      failures.push(`  ${violation.id} (${violation.impact}): ${violation.help}\n      ${shown}${more}`);
    }
  }
  for (const entry of mine) {
    if (!seen.has(allowKey(entry))) {
      failures.push(`  stale allowlist entry, remove it from axe-allowlist.json: ${allowKey(entry)}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`accessibility check "${label}" failed:\n${failures.join("\n")}`);
  }
}
