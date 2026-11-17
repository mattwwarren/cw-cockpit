import assert from "node:assert/strict";
import { test } from "node:test";
import { runningServer } from "../servers-api.mjs";

/** @param {Partial<import("../servers-api.mjs").TmuxSession>} over */
const session = (over) => ({
  name: "cockpit-workspace-1bba",
  purpose: "server",
  launcher: "dev-queue",
  label: "cw dev-queue · workspace",
  dir: "/w",
  exited: false,
  ...over,
});

test("runningServer finds the live session of that server command in that directory", () => {
  const live = session({});
  assert.equal(runningServer([live], "dev-queue", "/w"), live);
});

test("runningServer ignores exited copies, other commands, other directories and terminals", () => {
  const sessions = [
    session({ name: "cockpit-workspace-0a32", exited: true }),
    session({ name: "cockpit-workspace-558a", launcher: "pr-channel" }),
    session({ name: "cockpit-other-1111", dir: "/w/other" }),
    session({ name: "cockpit-workspace-3626", purpose: "terminal" }),
  ];
  assert.equal(runningServer(sessions, "dev-queue", "/w"), null);
});

test("runningServer picks the live copy among dead ones left by failed starts", () => {
  const live = session({ name: "cockpit-workspace-1bba" });
  const sessions = [
    session({ name: "cockpit-workspace-0a32", exited: true }),
    live,
    session({ name: "cockpit-workspace-8534", exited: true }),
  ];
  assert.equal(runningServer(sessions, "dev-queue", "/w"), live);
});
