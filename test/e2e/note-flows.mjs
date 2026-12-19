// Steps shared by the scratch note suites. Every helper takes the running cockpit and acts on the
// active tab.

import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/**
 * A cockpit whose tests each start with no tabs and the config it was launched with.
 * @returns the cockpit and the `reset` to run before each test
 */
export async function launchNoteCockpit() {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  const config = readFileSync(c.configPath, "utf8");
  const reset = async () => {
    writeFileSync(c.configPath, config);
    rmSync(join(c.root, "notes"), { recursive: true, force: true });
    await c.page.evaluate(() => localStorage.clear());
    await c.page.reload();
    await c.page.locator("#treelist .noderow").first().waitFor();
  };
  return { c, reset };
}

export const notesDir = (c) => join(c.root, "notes", "scratch");

export const files = (dir) => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};

export const editor = (c) => c.page.locator(".tabview.active textarea.note-text");
export const status = (c) => c.page.locator(".tabview.active .note-status");
export const tabCount = (c) => c.page.locator("#tabs .tab").count();
export const clickTabClose = (c) => c.page.locator("#tabs .tab .x").last().click();

export const statusStarts = (c, start) =>
  until(`the status to start "${start}"`, async () => (await status(c).textContent())?.startsWith(start));

export async function newNote(c) {
  const had = await tabCount(c);
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "New scratch note" }).click();
  await until("the note's tab", async () => (await tabCount(c)) > had);
  await editor(c).waitFor();
}

/** The one note file, once it holds `text`. */
export async function savedFile(c, text, dir = notesDir(c)) {
  const matchingFile = () => {
    for (const name of files(dir)) {
      if (!name.endsWith(".md")) continue;
      try {
        if (readFileSync(join(dir, name), "utf8") === text) return name;
      } catch {
        // An atomic save may replace a file between listing and reading it.
      }
    }
    return undefined;
  };
  await until(`the note to be saved as ${JSON.stringify(text)}`, () => matchingFile() !== undefined);
  const name = matchingFile();
  if (!name) throw new Error(`the note ${JSON.stringify(text)} disappeared after it was saved`);
  return join(dir, name);
}

/** Leaves the editor and comes back, which re-reads the file when there is nothing unsaved. */
export async function refocus(c) {
  await editor(c).evaluate((el) => el.blur());
  await editor(c).focus();
}
