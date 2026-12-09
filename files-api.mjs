// The page's access to workspace files: previews (preview-api.mjs, read-only) and scratch notes
// (notes-api.mjs). Both follow the launcher config and the same LAN rule.

import { loadConfig } from "./launcher.mjs";
import { readNotesDir } from "./notes.mjs";
import { createNotesApi } from "./notes-api.mjs";
import { createPreviewApi } from "./preview-api.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */

/**
 * @param {Omit<Parameters<typeof createNotesApi>[0], "getDir"> & { configPath: string }} deps
 * @returns {(req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>}
 */
export function createFilesApi({ configPath, ...shared }) {
  const getRoot = async () => (await loadConfig(configPath)).root;
  const previewApi = createPreviewApi({ ...shared, getRoot });
  const notesApi = createNotesApi({ ...shared, getDir: async () => readNotesDir(configPath, await getRoot()) });
  return async (req, res, url) => (await previewApi(req, res, url)) || notesApi(req, res, url);
}
