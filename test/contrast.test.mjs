// WCAG contrast of the design tokens, by role, in both themes. axe only sees the states a page is
// in when it is scanned (never hover or a status that is not on screen), so the token pairs are
// checked here once: any fill, text or rule that uses a token inherits the verdict.
//   text roles: >= 4.5:1 on every surface; UI roles (rules, status dots): >= 3:1.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const TOKENS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "public", "styles", "tokens.css"),
  "utf8",
);
const TEXT_MIN = 4.5;
const UI_MIN = 3;

/** `--name: #hex` declarations in a CSS block. */
function hexTokens(/** @type {string} */ block) {
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{3,6})\b/g)].map((m) => [m[1], m[2]]));
}

// The dark palette is defined once, as `--dark-<name>` beside the light tokens, and the two dark
// blocks (system preference, forced theme) switch the live tokens to it.
const all = hexTokens(TOKENS);
const light = Object.fromEntries(Object.entries(all).filter(([name]) => !name.startsWith("dark-")));
const darkOnly = Object.fromEntries(
  Object.entries(all)
    .filter(([name]) => name.startsWith("dark-"))
    .map(([name, hex]) => [name.slice("dark-".length), hex]),
);
assert.ok(Object.keys(darkOnly).length > 0, "tokens.css defines the dark palette");
const dark = { ...light, ...darkOnly };

test("every dark token replaces a light one, and both dark triggers switch the whole palette", () => {
  for (const name of Object.keys(darkOnly)) assert.ok(name in light, `--dark-${name} has no light counterpart`);
  const switched = (/** @type {string} */ selector) => {
    const at = TOKENS.indexOf(selector);
    assert.ok(at > 0, `tokens.css has ${selector}`);
    const block = TOKENS.slice(at, TOKENS.indexOf("}", at));
    return [...block.matchAll(/--([\w-]+):\s*var\(--dark-([\w-]+)\)/g)].map((m) => {
      assert.equal(m[1], m[2], `--${m[1]} must take --dark-${m[1]}`);
      return m[1];
    });
  };
  const expected = [...TOKENS.matchAll(/--dark-([\w-]+):/g)].map((m) => /** @type {string} */ (m[1])).sort();
  assert.deepEqual(switched(':root:not([data-theme="light"]) {').sort(), expected);
  assert.deepEqual(switched(':root[data-theme="dark"] {').sort(), expected);
});

/** Relative luminance of `#rgb` / `#rrggbb`. */
function luminance(/** @type {string} */ hex) {
  const full = hex.length === 4 ? `#${[...hex.slice(1)].map((d) => d + d).join("")}` : hex;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const channel = Number.parseInt(full.slice(i, i + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * /** @type {number} */ (r) + 0.7152 * /** @type {number} */ (g) + 0.0722 * /** @type {number} */ (b);
}
const ratio = (/** @type {string} */ a, /** @type {string} */ b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return /** @type {number} */ (hi + 0.05) / /** @type {number} */ (lo + 0.05);
};

const SURFACES = ["bg", "panel", "term-bg"];
/** @type {[string, string[], number, string][]} [foreground token, background tokens, minimum ratio, what it is] */
const PAIRS = [
  ["fg", SURFACES, TEXT_MIN, "body text"],
  ["muted", SURFACES, TEXT_MIN, "secondary text"],
  ["accent", ["bg", "panel"], TEXT_MIN, "accent text (selected item, links)"],
  ["bad", ["bg", "panel"], TEXT_MIN, "error text"],
  ["warn", ["bg", "panel"], TEXT_MIN, "warning text"],
  ["done", ["bg", "panel"], TEXT_MIN, "success text"],
  ["on-accent", ["accent", "warn", "bad"], TEXT_MIN, "text on accent, warning and error fills"],
  ["line", ["bg", "panel", "term-bg"], UI_MIN, "structural rules and control borders"],
  ["accent", SURFACES, UI_MIN, "focus ring and active-tab bar"],
  ["working", SURFACES, UI_MIN, "status dot: working"],
  ["idle", SURFACES, UI_MIN, "status dot: idle"],
  ["done", SURFACES, UI_MIN, "status dot: done"],
  ["warn", SURFACES, UI_MIN, "status dot: waiting"],
  ["bad", SURFACES, UI_MIN, "status dot: failed"],
];

for (const [theme, tokens] of /** @type {const} */ ([
  ["light", light],
  ["dark", dark],
])) {
  test(`${theme} theme: token pairs meet WCAG AA contrast`, () => {
    const failures = [];
    for (const [fg, backgrounds, min, role] of PAIRS) {
      for (const bg of backgrounds) {
        const [a, b] = [
          tokens[/** @type {keyof typeof tokens} */ (fg)],
          tokens[/** @type {keyof typeof tokens} */ (bg)],
        ];
        assert.ok(a && b, `token --${fg} or --${bg} missing (hex values only)`);
        const got = ratio(a, b);
        if (got < min) failures.push(`--${fg} ${a} on --${bg} ${b} = ${got.toFixed(2)}:1, needs ${min}:1 (${role})`);
      }
    }
    assert.deepEqual(failures, []);
  });
}
