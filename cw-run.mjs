// Runs one `cw` read command and parses its JSON. The feed (cw_feed.mjs) decides which and how often.

import { execFile } from "node:child_process";

/**
 * @param {string[]} args
 * @returns {Promise<unknown>}
 */
export function runCw(args) {
  return new Promise((resolve, reject) => {
    execFile("cw", args, { timeout: 25000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(err);
      try {
        resolve(JSON.parse(stdout));
      } catch (e) {
        reject(e);
      }
    });
  });
}
