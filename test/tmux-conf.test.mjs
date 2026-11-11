// tmux.conf must mean the same thing on every tmux the cockpit supports (preflight: >= 3.2). A
// developer laptop runs a newer tmux than CI (Ubuntu 24.04, tmux 3.4), so a construct only a new
// tmux understands passes locally and misbehaves elsewhere. These checks read the file, not tmux.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const CONF = readFileSync(new URL("../tmux.conf", import.meta.url), "utf8");

/** Each `#{||:...}` / `#{&&:...}` in `text` with its operand count (top-level commas + 1). */
function logicalOperators(text) {
  const found = [];
  for (let i = text.indexOf("#{"); i >= 0; i = text.indexOf("#{", i + 1)) {
    const op = text.slice(i + 2, i + 5);
    if (op !== "||:" && op !== "&&:") continue;
    let depth = 0;
    let operands = 1;
    let j = i + 5;
    for (; j < text.length; j++) {
      if (text.startsWith("#{", j)) {
        depth += 1;
        j += 1;
      } else if (text[j] === "}") {
        if (depth === 0) break;
        depth -= 1;
      } else if (text[j] === "," && depth === 0) operands += 1;
    }
    found.push({ expr: text.slice(i, j + 1), operands });
  }
  return found;
}

test("the operand counter sees nesting", () => {
  assert.deepEqual(
    logicalOperators("#{||:#{a},#{||:#{b},#{c}}}").map((f) => f.operands),
    [2, 2],
  );
  assert.equal(logicalOperators("#{||:#{a},#{b},#{c}}")[0].operands, 3);
});

test("every #{||:} and #{&&:} in tmux.conf takes exactly two operands (tmux 3.4 has no n-ary form)", () => {
  // On tmux 3.4 `#{||:0,0,0}` is 1: the third operand is not a third test. A three-operand
  // WheelUpPane condition was always true there, so the wheel never scrolled a shell's history.
  const ops = logicalOperators(CONF);
  assert.ok(ops.length > 0, "expected the mouse bindings' conditions in tmux.conf");
  for (const { expr, operands } of ops) assert.equal(operands, 2, `nest it instead: ${expr}`);
});
