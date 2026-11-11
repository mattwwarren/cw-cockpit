// The monospace stack is named once, as --font-mono in tokens.css. The token gate cannot see
// font-family lists, so without this a new rule could name its own stack and quietly miss the
// bundled face.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const STACK_WORDS = /ui-monospace|DejaVu|\bmonospace\b|Monaspace/;

/** @param {string} dir @returns {string[]} */
const filesUnder = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)],
  );

test("no stylesheet or script outside the token and font declarations names a monospace stack", () => {
  const allowed = new Set(["styles/tokens.css", "styles/fonts.css", "core/fonts.js"]);
  const offenders = [];
  for (const file of filesUnder(PUBLIC)) {
    const rel = file.slice(PUBLIC.length + 1);
    if (!/\.(css|js|html)$/.test(rel) || allowed.has(rel)) continue;
    const hit = readFileSync(file, "utf8")
      .split("\n")
      .findIndex((line) => STACK_WORDS.test(line));
    if (hit !== -1) offenders.push(`${rel}:${hit + 1}`);
  }
  assert.deepEqual(offenders, [], "use var(--font-mono) (or read it from JS), do not name a stack");
});

test("the token puts the bundled face first and keeps the system stack behind it", () => {
  const tokens = readFileSync(join(PUBLIC, "styles", "tokens.css"), "utf8");
  assert.match(tokens, /--font-mono: "Monaspace Neon", ui-monospace, "DejaVu Sans Mono", monospace;/);
});
