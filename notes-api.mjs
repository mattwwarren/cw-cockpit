// /api/notes/read and /api/notes/save: the scratch note pane's file access (notes.mjs). Writing
// files follows the same rule as launching a shell: refused on a LAN bind unless it is allowed.

import { errMessage } from "./errors.mjs";
import { RequestError } from "./launcher.mjs";
import { MAX_NOTE_BYTES, notePath, readNote, saveNote } from "./notes.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */

// JSON escaping can make a byte six ("\u0001").
const BODY_MAX = MAX_NOTE_BYTES * 6 + 1024;

/**
 * @param {{
 *   getDir: () => Promise<string>,
 *   sendJson: (res: ServerResponse, status: number, body: unknown) => void,
 *   readJson: (req: IncomingMessage, max: number) => Promise<Record<string, unknown>>,
 *   requireSameOriginJsonPost: (req: IncomingMessage) => void,
 *   isAllowed: (req: IncomingMessage) => boolean,
 * }} deps
 * @returns {(req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>}
 */
export function createNotesApi({ getDir, sendJson, readJson, requireSameOriginJsonPost, isAllowed }) {
  return async function notesApi(req, res, url) {
    const saving = url.pathname === "/api/notes/save";
    if (!saving && url.pathname !== "/api/notes/read") return false;
    try {
      if (!isAllowed(req)) throw new RequestError("notes need COCKPIT_ALLOW_LAN_LAUNCH=1 on a LAN bind", 403);
      if (saving) requireSameOriginJsonPost(req);
      else if (req.method !== "GET") throw new RequestError("GET required", 405);
      const body = saving ? await readJson(req, BODY_MAX) : null;
      const dir = await getDir();
      const name = body ? body.name : url.searchParams.get("name");
      const path = notePath(dir, name);
      const result = body
        ? await saveNote(dir, name, { text: body.text, version: body.version, force: body.force })
        : await readNote(dir, name);
      sendJson(res, 200, { ...result, path });
    } catch (e) {
      if (e instanceof RequestError) sendJson(res, e.status, { error: e.message });
      else sendJson(res, 502, { error: errMessage(e) });
    }
    return true;
  };
}
