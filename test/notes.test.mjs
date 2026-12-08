import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readNote, readNotesDir, resolveNotesDir, saveNote } from "../notes.mjs";
import { createNotesApi } from "../notes-api.mjs";
import { isNoteName, newNoteName, noteLabel, notesDirProblems } from "../public/lib/notes.js";

const NAME = "2026-12-08-091500.md";

const tempDir = async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "notes-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

test("note names: made from the local time, numbered when taken, and nothing else is accepted", () => {
  const at = new Date(2026, 11, 8, 9, 15, 0);
  assert.equal(newNoteName(at, new Set()), NAME);
  assert.equal(newNoteName(at, new Set([NAME])), "2026-12-08-091500-2.md");
  assert.equal(noteLabel(NAME), "Note 12-08 09:15");
  assert.equal(noteLabel("2026-12-08-091500-2.md"), "Note 12-08 09:15 (2)");
  for (const bad of ["../x.md", "a.md", "2026-12-08-091500.txt", `x/${NAME}`, "", null])
    assert.equal(isNoteName(bad), false, String(bad));
});

test("the notes folder: default under the root; relative, ~/ and absolute values", () => {
  assert.equal(resolveNotesDir(undefined, "/ws", "/home/u"), "/ws/notes/scratch");
  assert.equal(resolveNotesDir("scratch", "/ws", "/home/u"), "/ws/scratch");
  assert.equal(resolveNotesDir("~/n", "/ws", "/home/u"), "/home/u/n");
  assert.equal(resolveNotesDir("/srv/n", "/ws", "/home/u"), "/srv/n");
  assert.equal(resolveNotesDir(42, "/ws", "/home/u"), "/ws/notes/scratch");
  assert.deepEqual(notesDirProblems(undefined), []);
  assert.equal(notesDirProblems("").length, 1);
  assert.equal(notesDirProblems("a\u0000b").length, 1);
  assert.equal(notesDirProblems(42).length, 1);
});

test("the configured folder is read from the launcher config; a missing file gives the default", async (t) => {
  const dir = await tempDir(t);
  const config = join(dir, "config.json");
  assert.equal(await readNotesDir(config, "/ws"), "/ws/notes/scratch");
  await writeFile(config, JSON.stringify({ notesDir: "pad" }));
  assert.equal(await readNotesDir(config, "/ws"), "/ws/pad");
  // A broken file must not quietly send notes to another folder.
  await writeFile(config, "{ nope");
  await assert.rejects(readNotesDir(config, "/ws"), /notes folder is unknown/);
});

test("saving creates the folder; a change made elsewhere is a conflict, never an overwrite", async (t) => {
  const dir = join(await tempDir(t), "a", "b");
  assert.deepEqual(await readNote(dir, NAME), { text: "", version: "" });
  const first = await saveNote(dir, NAME, { text: "one", version: "" });
  assert.equal(await readFile(join(dir, NAME), "utf8"), "one");
  await writeFile(join(dir, NAME), "theirs");
  await assert.rejects(saveNote(dir, NAME, { text: "mine", version: first.version }), { status: 409 });
  assert.equal(await readFile(join(dir, NAME), "utf8"), "theirs");
  await saveNote(dir, NAME, { text: "mine", version: first.version, force: true });
  assert.equal(await readFile(join(dir, NAME), "utf8"), "mine");
});

test("a symlink in the notes folder is neither read nor written through", async (t) => {
  const dir = await tempDir(t);
  await writeFile(join(dir, "secret"), "keep");
  await symlink(join(dir, "secret"), join(dir, NAME));
  await assert.rejects(readNote(dir, NAME), { status: 400 });
  await assert.rejects(saveNote(dir, NAME, { text: "x", version: "", force: true }), { status: 400 });
  assert.equal(await readFile(join(dir, "secret"), "utf8"), "keep");
});

test("the API refuses a LAN bind, a bad name and a cross-origin save", async (t) => {
  const dir = await tempDir(t);
  /** @param {{ allowed?: boolean, method?: string, path: string, body?: Record<string, unknown>, guard?: () => void }} request */
  const call = async ({ allowed = true, method = "GET", path, body = {}, guard = () => {} }) => {
    let answer;
    const api = createNotesApi({
      getDir: async () => dir,
      sendJson: (_res, status, json) => {
        answer = { status, json };
      },
      readJson: async () => body,
      requireSameOriginJsonPost: guard,
      isAllowed: () => allowed,
    });
    const request = /** @type {any} */ ({ method });
    assert.equal(await api(request, /** @type {any} */ ({}), new URL(path, "http://x")), true);
    return answer;
  };
  const read = `/api/notes/read?name=${NAME}`;
  assert.equal((await call({ path: read, allowed: false })).status, 403);
  assert.equal((await call({ path: "/api/notes/read?name=../x.md" })).status, 400);
  assert.deepEqual((await call({ path: read })).json, { text: "", version: "", path: join(dir, NAME) });
  const refused = Object.assign(new Error("bad origin"), { status: 403 });
  const guard = () => {
    throw refused;
  };
  const body = { name: NAME, text: "x", version: "" };
  const save = { method: "POST", path: "/api/notes/save", body };
  assert.equal((await call({ ...save, guard })).status, 502, "a plain error is not trusted as a status");
  assert.equal((await call(save)).status, 200);
  assert.equal((await call({ ...save, body: { ...body, text: 5 } })).status, 400);
});
