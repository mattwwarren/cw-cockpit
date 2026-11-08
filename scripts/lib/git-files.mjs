import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** Exit code for "the check itself could not run" (never a pass). */
export const EXIT_CANNOT_RUN = 2;

/** Print a message and stop with the fail-closed exit code. */
export function cannotRun(message) {
  console.error(message);
  process.exit(EXIT_CANNOT_RUN);
}

/**
 * Tracked and untracked-but-not-ignored files matching the pathspecs, read from disk.
 * Fails closed (exit 2) when git cannot list the tree. Files deleted from disk but still
 * in the index are skipped: there is nothing there to check.
 * @param {string[]} pathspecs
 * @param {(path: string) => boolean} [keep]
 * @returns {{path: string, text: string}[]}
 */
export function readTree(pathspecs, keep = () => true) {
  let listing = "";
  try {
    listing = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...pathspecs],
      {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
  } catch (err) {
    cannotRun(`cannot list files with git (${err.message.split("\n")[0]}); refusing to call the tree clean`);
  }
  const paths = [...new Set(listing.split("\0").filter(Boolean))].filter(keep).sort();
  const files = [];
  for (const path of paths) {
    try {
      files.push({ path, text: readFileSync(path, "utf8") });
    } catch (err) {
      if (err.code !== "ENOENT") cannotRun(`cannot read ${path}: ${err.message}`);
    }
  }
  return files;
}
