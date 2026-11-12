// One-time self-repair for a skipped Electron download, for a real `cw-cockpit` launch only.
//
// Why it exists: a managed `.npmrc` with `ignore-scripts=true`, a package manager that blocks
// dependency build scripts, or an offline first install leave the `electron` package without its
// binary. `preflight.mjs` detects that; this module acts on it by running Electron's own
// installer (`node_modules/electron/install.js`) and looking again.
//
// It is a separate module because `preflight.mjs` is imported by code that must stay free of side
// effects (the generated launcher stub's `launcher-boot.mjs`), and because the policy of when a
// download is acceptable lives here, beside the code it governs:
//
//  - never for `--check` (the caller does not call this), which stays read-only and offline;
//  - never with ELECTRON_OVERRIDE_DIST_PATH set (`checkElectron` leaves `installScript` unset:
//    the binary is expected elsewhere, so a download would not fix the lookup);
//  - never when nobody can see it: without a terminal on stderr (the Linux menu entry runs with
//    `Terminal=false`) a ~100MB download would look like a hang, and a failure would be retried
//    silently on every launch. The fatal finding, with the manual command, stands instead;
//  - never when CW_COCKPIT_NO_AUTO_INSTALL is set: a managed machine that disabled install
//    scripts on purpose can keep that policy.

import { spawnSync } from "node:child_process";

/** Environment variable that turns the automatic download off. */
export const OPT_OUT_ENV = "CW_COCKPIT_NO_AUTO_INSTALL";
/** Upper bound on the installer: long enough for a slow link, short enough that a stalled one ends. */
export const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * @typedef {import("./preflight.mjs").Finding} Finding
 * @typedef {{ status: number | null, signal: string | null, error?: Error }} InstallResult
 */

/**
 * Runs Electron's installer with the terminal attached, so its progress bar and errors are seen.
 * @param {string} script
 * @returns {InstallResult}
 */
const defaultRun = (script) => {
  const r = spawnSync(process.execPath, [script], {
    stdio: "inherit",
    timeout: INSTALL_TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  return { status: r.status, signal: r.signal, error: r.error };
};

/**
 * Why the installer did not leave a binary, in words for the person at the terminal. `status` is
 * null when the child was killed or never started, so it cannot be printed as a status.
 * @param {InstallResult} result
 * @returns {string}
 */
export function describeInstallResult({ status, signal, error }) {
  if (error && "code" in error && error.code === "ETIMEDOUT") {
    return `the installer timed out after ${INSTALL_TIMEOUT_MS / 60000} minutes and was stopped`;
  }
  if (error) return `the installer could not start: ${error.message}`;
  if (signal) return `the installer was killed by ${signal}`;
  if (status === 0) return "the installer finished but left no binary";
  return `the installer exited with status ${status}`;
}

/**
 * @param {Finding & { path?: string, installScript?: string }} finding  A `checkElectron` result.
 * @param {{
 *   recheck: () => Finding & { path?: string },
 *   run?: (script: string) => InstallResult,
 *   env?: NodeJS.ProcessEnv,
 *   interactive?: boolean,
 * }} opts  `recheck` is required: it must look where `finding` looked, so the caller that built
 *   `finding` with a custom package dir or environment passes the matching check.
 * @returns {Finding & { path?: string }}  The finding unchanged when no repair applies, else the
 *   fresh check, with the reason appended when the download did not fix it.
 */
export function repairElectron(
  finding,
  { recheck, run = defaultRun, env = process.env, interactive = Boolean(process.stderr.isTTY) },
) {
  if (finding.level === "ok" || finding.installScript === undefined) return finding;
  if (env[OPT_OUT_ENV] || !interactive) return finding;
  console.error("Electron's binary is missing; downloading it now (one time, about 100MB)...");
  const result = run(finding.installScript);
  const again = recheck();
  if (again.path !== undefined) return again;
  return {
    ...again,
    message: `${again.message}\n      (tried to fetch it automatically: ${describeInstallResult(result)}. Behind a proxy or mirror? Set ELECTRON_GET_USE_PROXY=true with HTTPS_PROXY, or ELECTRON_MIRROR; see https://www.electronjs.org/docs/latest/tutorial/installation. ${OPT_OUT_ENV}=1 turns this off)`,
  };
}
