// How the cw feed is timed: how often it polls cw, and the cw scheduler tick the board's waiting rules
// assume. Both are schema settings (config.schema.json, `cwFeedIntervalSeconds` and `cwTickSeconds`) with
// an environment override (`x-env`); runtime-settings.mjs resolves them.
import { numberSetting, readRuntimeSettings } from "./runtime-settings.mjs";

/**
 * @param {string} configPath
 * @param {Record<string, string | undefined>} [env]
 */
export async function cwFeedConfig(configPath, env = process.env) {
  const settings = await readRuntimeSettings(configPath, env);
  return {
    intervalMs: numberSetting(settings, "cwFeedIntervalSeconds") * 1000,
    tickSeconds: numberSetting(settings, "cwTickSeconds"),
  };
}
