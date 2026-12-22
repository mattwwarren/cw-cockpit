// How the page talks to the server: every request carries the per-run token.
import { PTY_IDENTITY_QUERY_KEY } from "../lib/claude-agent.js";

const token = new URLSearchParams(location.search).get("t") ?? "";
export const q = `t=${encodeURIComponent(token)}`;

/** GET `path` (which may already carry a query string) and return the parsed body; throws on a non-2xx. */
export async function getJson(path, { useResponseError = false } = {}) {
  const r = await fetch(`${path}${path.includes("?") ? "&" : "?"}${q}`);
  if (!r.ok) {
    if (useResponseError) {
      let responseMessage = null;
      try {
        const body = await r.json();
        if (body && typeof body.error === "string" && body.error.trim()) responseMessage = body.error;
      } catch {
        /* Use the HTTP status when the error body is unreadable. */
      }
      if (responseMessage !== null) throw new Error(responseMessage);
    }
    throw new Error(`HTTP ${r.status}`);
  }
  return r.json();
}

/**
 * POST a JSON payload and return the parsed body. On a non-2xx it throws the server's own error
 * message (or "HTTP <status>" when it sent none), with the HTTP status as the error's `status`.
 */
export async function postJson(path, payload) {
  const r = await fetch(`${path}?${q}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await r.json().catch((error) => {
    if (r.ok) throw error;
    return {}; // a refusal without a JSON body (a plain-text 403) is reported by its HTTP status
  });
  if (!r.ok) throw Object.assign(new Error(body.error ?? `HTTP ${r.status}`), { status: r.status });
  return body;
}

export function ptyUrl(pane) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const dims = `rows=${pane.term.rows}&cols=${pane.term.cols}`;
  const identity = pane.expectedSessionId
    ? `&${PTY_IDENTITY_QUERY_KEY}=${encodeURIComponent(pane.expectedSessionId)}`
    : "";
  return `${proto}://${location.host}/pty?kind=${pane.kind}&id=${encodeURIComponent(pane.sid)}&${dims}${identity}&${q}`;
}
