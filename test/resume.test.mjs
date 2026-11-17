import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanEnded, endedText, resumingText } from "../public/lib/resume.js";

test("an ended Claude terminal offers its conversation; any other offers to start again", () => {
  assert.match(endedText({ claude: true }), /Resume the conversation/);
  assert.match(endedText({ claude: false }), /Start it again here/);
  assert.match(endedText(null), /Start it again here/);
  assert.match(resumingText({ claude: true }), /conversation/);
  assert.match(resumingText({ claude: false }), /again/);
});

test("cleanEnded keeps well-formed entries and drops the rest", () => {
  assert.deepEqual(cleanEnded({ name: "cockpit-a-1", dir: "/w", label: "Claude · a", claude: true, extra: 1 }), {
    name: "cockpit-a-1",
    dir: "/w",
    label: "Claude · a",
    claude: true,
  });
  assert.equal(cleanEnded({ name: "cockpit-a-1", dir: "/w", label: "x", claude: "yes" })?.claude, false);
  for (const bad of [null, "x", { name: 1, dir: "/w", label: "x" }, { name: "n", label: "x" }])
    assert.equal(cleanEnded(bad), null);
});
