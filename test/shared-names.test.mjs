// The names several modules agree on are defined once (public/lib/kinds.js, events.js, identifiers.js).
// These tests pin the values the server, the page and the JSON schemas all depend on.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MODES } from "../public/lib/config-doc.js";
import {
  CONFIG_SAVED_EVENT,
  DESKTOP_ACTION_EVENT,
  PREVIEW_OPEN_EVENT,
  SERVER_CONFIG_SAVED_EVENT,
} from "../public/lib/events.js";
import { ENV_NAME_RE, ID_MAX_LENGTH, ID_RE } from "../public/lib/identifiers.js";
import {
  isServerTerminal,
  KIND_CLAUDE,
  KIND_PREVIEW,
  KIND_TMUX,
  PURPOSE_SERVER,
  PURPOSE_TERMINAL,
} from "../public/lib/kinds.js";

const schemaFile = (/** @type {string} */ name) =>
  JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));

test("isServerTerminal is true only for a server-purpose terminal", () => {
  assert.equal(isServerTerminal({ purpose: PURPOSE_SERVER }), true);
  assert.equal(isServerTerminal({ purpose: PURPOSE_TERMINAL }), false);
  assert.equal(isServerTerminal({}), false);
  assert.equal(isServerTerminal(null), false);
  assert.equal(isServerTerminal(undefined), false);
  assert.deepEqual(
    [KIND_TMUX, KIND_CLAUDE, PURPOSE_SERVER, PURPOSE_TERMINAL],
    ["tmux", "claude", "server", "terminal"],
  );
});

test("the id and environment-name rules match what both JSON schemas say", () => {
  for (const [file, collection] of /** @type {const} */ ([
    ["config.schema.json", "launchers"],
    ["server-config.schema.json", "servers"],
  ])) {
    const item = schemaFile(file).properties[collection].items.properties;
    assert.equal(item.id.pattern, ID_RE.source, `${file}: id pattern`);
    assert.equal(item.env.propertyNames.pattern, ENV_NAME_RE.source, `${file}: env name pattern`);
  }
  assert.ok(ID_RE.test("a".repeat(ID_MAX_LENGTH)));
  assert.ok(!ID_RE.test("a".repeat(ID_MAX_LENGTH + 1)));
  assert.ok(!ID_RE.test("-a") && !ID_RE.test("A") && !ID_RE.test(""));
  assert.ok(ENV_NAME_RE.test("_FOO1") && !ENV_NAME_RE.test("1FOO") && !ENV_NAME_RE.test("A-B"));
});

test("the saved-config events are the ones the editor modes announce", () => {
  assert.equal(MODES.launchers.savedEvent, CONFIG_SAVED_EVENT);
  assert.equal(MODES.servers.savedEvent, SERVER_CONFIG_SAVED_EVENT);
  assert.equal(DESKTOP_ACTION_EVENT, "cockpit:desktop-action");
});

test("the preview kind and its page event have the values the server-free page and the tests depend on", () => {
  assert.equal(KIND_PREVIEW, "preview");
  assert.equal(PREVIEW_OPEN_EVENT, "cockpit:preview-open");
});
