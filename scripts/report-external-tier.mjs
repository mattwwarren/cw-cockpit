// Last step of .github/workflows/external-tier.yml: report a failed run as a GitHub issue.
// See scripts/lib/external-report.mjs. Node built-ins and local files only, so it still runs on
// the runner's own Node when an earlier setup step failed.
import { execFileSync } from "node:child_process";
import { reportExternalTier } from "./lib/external-report.mjs";
import { cannotRun } from "./lib/git-files.mjs";

const env = process.env;
const gh = (args) => execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

try {
  console.log(
    reportExternalTier({
      status: env.JOB_STATUS ?? "",
      runUrl: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
      sha: env.GITHUB_SHA ?? "",
      gh,
    }),
  );
} catch (err) {
  // The message carries gh's stderr. GH_TOKEN reaches gh through the environment, never argv.
  cannotRun(`cannot report the external tier result: ${err.message}`);
}
