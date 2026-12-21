import { commandAvailable } from "./launcher.mjs";
import { launchInputs } from "./launcher-terminal.mjs";

/** @param {{id: string, label: string, command: string[] | null, env?: Record<string, string>}[]} launchers */
export async function launcherSummaries(launchers) {
  return Promise.all(
    launchers.map(async (launcher) => ({
      id: launcher.id,
      label: launcher.label,
      available: await commandAvailable(launcher.command),
      inputs: launchInputs(launcher),
      // A plain login shell (`command: null`): what a one-click split should open.
      shell: launcher.command === null,
    })),
  );
}
