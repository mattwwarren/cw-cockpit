import assert from "node:assert/strict";
import test from "node:test";
import { formatArguments, parseArguments } from "../public/lib/command-line.js";

test("parseArguments splits whitespace and keeps quoted or escaped spaces together", () => {
  assert.deepEqual(parseArguments("  --flag value\t' two words ' \"more words\" escaped\\ value  "), [
    "--flag",
    "value",
    " two words ",
    "more words",
    "escaped value",
  ]);
});

test("parseArguments preserves empty quoted arguments and joins adjacent quoted parts", () => {
  assert.deepEqual(parseArguments("'' pre'fix'\"ed\""), ["", "prefixed"]);
});

test("formatArguments round-trips argv including quotes, backslashes and empty values", () => {
  const args = ["--append", "two words", "", "it's ready", "C:\\tools\\app"];
  assert.deepEqual(parseArguments(formatArguments(args)), args);
});

test("parseArguments reports unfinished quotes and escapes", () => {
  assert.throws(() => parseArguments("--name 'unfinished"), /Close the single quote/);
  assert.throws(() => parseArguments("trailing\\"), /Finish the escape/);
});
