// What /api/launchers answers for a config file, with nothing else running: no terminals, no records.
// Not a test file itself.

import { createSessionRecords } from "../session-records.mjs";
import { createTerminalsApi } from "../terminals-api.mjs";

/** @param {string} configPath @returns {Promise<any>} the response body */
export async function launchersResponse(configPath) {
  /** @type {any[]} */
  const sent = [];
  const api = createTerminalsApi({
    configPath,
    tmux: {
      list: async () => [],
      launch: async () => ({ name: "", label: "" }),
      kill: async () => {},
      listPanes: async () => "",
    },
    records: createSessionRecords({ file: null }),
    claudeSessions: null,
    shellAccess: () => true,
    claudeAttach: () => true,
    recording: true,
    readJson: async () => ({}),
    requireSameOriginJsonPost: () => {},
    requireShellAccess: () => {},
    sendJson: (_res, _status, body) => sent.push(body),
  });
  await api.launchers(/** @type {any} */ ({}), /** @type {any} */ ({}));
  return sent[0];
}
