// What the weekly external tier job does with its result (.github/workflows/external-tier.yml):
// a failed run opens one issue, or comments on the one already open. A passing run touches
// nothing, so a person closes the issue.

/** First line of the report issue's body: how a later run finds it, whatever its title is. */
export const MARKER = "<!-- external-tier-report -->";
export const TITLE = "External test tier is failing";

/**
 * @param {{status: string, runUrl: string, sha: string, gh: (args: string[]) => string}} input
 *   `status` is the Actions job status; `gh` runs the GitHub CLI, returns stdout and throws on failure.
 * @returns {string} what was done
 */
export function reportExternalTier({ status, runUrl, sha, gh }) {
  if (status === "success") return "external tier passed: nothing to report";
  if (status !== "failure") throw new Error(`unexpected job status: "${status}"`);

  const listing = gh(["issue", "list", "--state", "open", "--limit", "1000", "--json", "number,body"]);
  const issues = JSON.parse(listing);
  if (!Array.isArray(issues)) throw new Error("gh issue list printed something that is not an array");
  const open = issues
    .filter((issue) => issue.body.startsWith(MARKER))
    .map((issue) => issue.number)
    .sort((a, b) => a - b);

  const details = `Run: ${runUrl}\nCommit: ${sha}`;
  if (open.length > 0) {
    gh(["issue", "comment", String(open[0]), "--body", `The external tier failed again.\n\n${details}`]);
    return `commented on issue #${open[0]}`;
  }
  const body = `${MARKER}\nThe weekly external test tier (\`pnpm test:external\`) failed.\nA passing run leaves this issue open: close it once the failure is dealt with.\n\n${details}`;
  gh(["issue", "create", "--title", TITLE, "--body", body]);
  return "opened the report issue";
}
