/** @typedef {import("node:http").ServerResponse} ServerResponse */

// GET /api/preview: renders one workspace file for the preview pane. Contract (pinned by
// test/preview-api.test.mjs): 200 {source, html, etag, mtimeMs, size} or 200 {unchanged: true, etag};
// refusals are {error, code} with the status from preview.mjs; any other failure is 502
// {error: "preview failed", code: "failed"} (a transport fallback, not a typed code).

import { PreviewError, readPreview } from "./preview.mjs";
import { PREVIEW_CODES } from "./public/lib/kinds.js";

/**
 * @template {{ method?: string }} Req
 * @param {{
 *   getRoot: () => Promise<string>,
 *   sendJson: (res: ServerResponse, status: number, body: unknown) => void,
 *   isAllowed: (req: Req) => boolean,
 * }} deps
 * @returns {(req: Req, res: ServerResponse, url: URL) => Promise<boolean>}
 */
export function createPreviewApi({ getRoot, sendJson, isAllowed }) {
  return async function previewApi(req, res, url) {
    if (url.pathname !== "/api/preview") return false;
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "method not allowed", code: PREVIEW_CODES.METHOD_NOT_ALLOWED });
      return true;
    }
    if (!isAllowed(req)) {
      sendJson(res, 403, {
        error: "previews need COCKPIT_ALLOW_LAN_LAUNCH=1 on a LAN bind",
        code: PREVIEW_CODES.LAN_DISABLED,
      });
      return true;
    }
    try {
      const body = await readPreview({
        root: await getRoot(),
        path: url.searchParams.get("path") ?? undefined,
        etag: url.searchParams.get("etag") ?? undefined,
      });
      sendJson(res, 200, body);
    } catch (e) {
      if (e instanceof PreviewError) {
        sendJson(res, e.status, { error: e.message, code: e.code });
      } else {
        sendJson(res, 502, { error: "preview failed", code: PREVIEW_CODES.FAILED });
      }
    }
    return true;
  };
}
