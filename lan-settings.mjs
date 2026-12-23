// The server's side of the `lan` setting (public/lib/lan.js has its rules): which addresses this machine
// has to serve on, and who may save a change to it.

import { readFile, stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { MAX_CONFIG_BYTES, saveConfigText } from "./config-editor.mjs";
import { errMessage, isJsonObject } from "./errors.mjs";
import { RequestError } from "./launcher.mjs";
import { settingsDocument } from "./public/lib/config-schema.js";
import { LAN_MANAGE_DENIED } from "./public/lib/lan.js";

/** @typedef {import("./public/lib/lan.js").LanInterface} LanInterface */
/** @typedef {ReturnType<typeof import("node:os").networkInterfaces>} Interfaces */

/** The addresses LAN access can be served on: IPv4, not internal. @param {Interfaces} interfaces @returns {LanInterface[]} */
export const listLanInterfaces = (interfaces) =>
  Object.entries(interfaces).flatMap(([name, entries]) =>
    (entries ?? []).filter((e) => e.family === "IPv4" && !e.internal).map(({ address }) => ({ name, address })),
  );

/**
 * Why the chosen interface cannot be served on right now, or null. Its name and address must both match.
 * @param {LanInterface} chosen @param {Interfaces} interfaces
 */
export function liveAddressProblem({ name, address }, interfaces) {
  const entry = interfaces[name]?.find((e) => e.family === "IPv4" && e.address === address);
  if (!entry) return `${name} no longer has the address ${address}. Choose an interface again in General settings.`;
  return entry.internal ? `${address} is an internal address and cannot serve the LAN.` : null;
}

/** The saved form of a `lan` value: an empty block and an absent one are both null. @param {unknown} value */
const normalized = (value) => settingsDocument({ lan: value }).lan ?? null;

/**
 * The `lan` value on disk, null when there is none. A file that is missing, unreadable, not a JSON object or
 * larger than the editor reads holds none: the editor starts such a file from the defaults, and saving that
 * recovery must not be refused as a LAN change.
 * @param {string} path
 */
export async function readLan(path) {
  try {
    if ((await stat(path)).size > MAX_CONFIG_BYTES) return null;
    /** @type {unknown} */
    const config = JSON.parse(await readFile(path, "utf8"));
    return isJsonObject(config) ? normalized(config.lan) : null;
  } catch {
    return null;
  }
}

/**
 * Saves the launcher config under the LAN rules. A changed `lan` needs a listener that may manage it and must
 * be based on what is on disk (`lanBase`: the value the editor loaded). A save that leaves LAN access off
 * closes the LAN server before the file changes, and only a save that changed `lan` may start it, so one
 * that stopped for safety stays stopped through unrelated saves.
 * @param {object} request
 * @param {string} request.path
 * @param {unknown} request.text
 * @param {unknown} [request.lanBase]
 * @param {boolean} request.mayManageLan
 * @param {Pick<import("./lan-server.mjs").LanController, "apply" | "stop" | "reportUnsaved"> | null} request.lan
 *   null in a server that runs no LAN access of its own
 */
export async function saveLauncherConfig({ path, text, lanBase, mayManageLan, lan }) {
  let changed = false;
  let turnsOff = false;
  let wasOn = false;
  let closed = false;
  const result = await saveConfigText(path, text, {
    guard: async (valid) => {
      const next = normalized(JSON.parse(valid).lan);
      const disk = await readLan(path);
      changed = !isDeepStrictEqual(next, disk);
      turnsOff = mayManageLan && next?.enabled !== true;
      wasOn = disk?.enabled === true;
      if (!changed) return;
      if (!mayManageLan) throw new RequestError(LAN_MANAGE_DENIED, 403);
      if (lanBase === undefined || !isDeepStrictEqual(normalized(lanBase), disk))
        throw new RequestError(
          "LAN settings changed since this editor loaded them; close the editor and open it again",
          409,
        );
    },
    beforeWrite: async () => {
      if (!turnsOff) return;
      await lan?.stop();
      closed = true;
    },
  }).catch(async (err) => {
    if (closed && wasOn) await lan?.reportUnsaved(errMessage(err));
    throw err;
  });
  // The guard let a change through only for a listener that may manage LAN access.
  if (result.saved && changed) await lan?.apply();
  return result;
}
