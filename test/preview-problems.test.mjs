import assert from "node:assert/strict";
import { test } from "node:test";
import { problemText } from "../public/lib/preview-problems.js";

const ctx = { path: "/ws/a.md", root: "/ws" };

test("each typed error has plain-language text naming the file or the rule", () => {
  assert.match(problemText("not_found", ctx), /not found.*\/ws\/a\.md/i);
  assert.match(problemText("outside_root", ctx), /under \/ws/);
  assert.match(problemText("too_large", ctx), /2 MB/);
  assert.match(problemText("unsupported", ctx), /\.md.*\.html/);
  assert.match(problemText("bad_path", ctx), /preview/i);
  assert.match(problemText("lan_disabled", ctx), /COCKPIT_ALLOW_LAN_LAUNCH/);
  assert.match(problemText("network", ctx), /unavailable/i);
});

test("failed and any unknown code fall to the same default text, never blank or throwing", () => {
  const fallback = problemText("zzz-future-code", ctx);
  assert.match(fallback, /could not be previewed/i);
  assert.equal(problemText("failed", ctx), fallback);
});
