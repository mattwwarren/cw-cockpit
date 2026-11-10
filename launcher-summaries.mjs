import { commandAvailable } from "./launcher.mjs";
import { templateNames } from "./public/lib/template-values.js";

/** @param {{id: string, label: string, command: string[] | null}[]} launchers */
export async function launcherSummaries(launchers) {
  return Promise.all(
    launchers.map(async (launcher) => ({
      id: launcher.id,
      label: launcher.label,
      available: await commandAvailable(launcher.command),
      inputs: templateNames(launcher.command),
      // A plain login shell (`command: null`): what a one-click split should open.
      shell: launcher.command === null,
    })),
  );
}
