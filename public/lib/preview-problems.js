// User-facing text for a preview refusal. Pure: no DOM.
// `failed` (a transport-level 502) and any code this build does not know fall to the default text,
// so a server code added later never renders blank or throws.

/**
 * @param {string} code  a typed refusal code, `failed`, or `network`
 * @param {{ path: string, root: string }} ctx
 * @returns {string}
 */
export function problemText(code, { path, root }) {
  switch (code) {
    case "not_found":
      return `Not found: ${path}. The last text shown is kept.`;
    case "outside_root":
      return `Outside the workspace: previews must be under ${root}.`;
    case "too_large":
      return "This file is larger than 2 MB, so it is not previewed.";
    case "unsupported":
      return "Only .md, .markdown, .html and .htm files can be previewed.";
    case "bad_path":
      return "This path is not one a preview can open.";
    case "lan_disabled":
      return "Previews on a LAN bind need COCKPIT_ALLOW_LAN_LAUNCH=1 on the server.";
    case "network":
      return "The cockpit server is unavailable. Retrying.";
    default:
      return "This file could not be previewed.";
  }
}
