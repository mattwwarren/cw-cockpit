// What the installed app (launcher-install.mjs) does before it hands over to main.mjs: fix PATH,
// check the environment, and notice that the app it runs in is out of step with the package.
// It lives here, not in the generated stub, so tsc, biome and the tests see it.

import { createRequire } from "node:module";
import { checkEnvironment, formatFindings, hasFatal } from "./preflight.mjs";
import { applyLoginPath, applyUtf8Locale } from "./shell-env.mjs";

/**
 * The version of the `electron` package this cockpit was installed with, or null if unreadable.
 * @returns {string | null}
 */
export function installedElectronVersion() {
  try {
    return createRequire(import.meta.url)("electron/package.json").version;
  } catch {
    return null;
  }
}

/**
 * A reason the app should not open the window, as text for a dialog, or null when it can go on.
 * The app is a copy of Electron made at install time but runs the package's code live, so a
 * package upgrade that bumps Electron leaves the two out of step until the command is run again.
 * @param {{
 *   running?: string | undefined,
 *   installed?: string | null,
 *   login?: Parameters<typeof applyLoginPath>[0],
 *   check?: typeof checkEnvironment,
 * }} [opts]
 * @returns {string | null}
 */
export function launcherProblem({
  running = process.versions.electron,
  installed = installedElectronVersion(),
  login = {},
  check = checkEnvironment,
} = {}) {
  // `force`: this app is never started from a terminal, whatever its stdin looks like.
  applyLoginPath({ ...login, force: true });
  applyUtf8Locale({ ...(login.env && { env: login.env }), ...(login.platform && { platform: login.platform }) });
  const findings = check();
  if (hasFatal(findings)) return formatFindings(findings).join("\n");
  if (running && installed && running !== installed) {
    return `This app runs Electron ${running}, but the installed cw-cockpit package uses Electron ${installed}. Run \`cw-cockpit --install-launcher\` to rebuild the app.`;
  }
  return null;
}
