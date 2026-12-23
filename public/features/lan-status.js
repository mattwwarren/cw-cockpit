// The LAN server's line in the Servers drawer: where it serves or why it stopped, and, on the desktop
// app's own page, Copy URL and Turn off. It is not a server command, so it has no terminal and stays out
// of servers.js. The state is the server's (/api/lan): this module only shows it.

import { getJson, postJson } from "../core/api.js";
import { lanCopy, lanOff, lanStatus, lanStatusText, serverConfigBtn, serverStart } from "../core/dom.js";
import { CONFIG_SAVED_EVENT } from "../lib/events.js";

const POLL_MS = 5000;
const COPIED = "URL copied. It changes when LAN access is turned on again or Cockpit restarts.";

/** @typedef {{ manage: boolean, state: "off" | "on" | "failed", interface?: string, address?: string, port?: number, error?: string }} Lan */

/** @type {Lan} */
let shown = { manage: false, state: "off" };
let note = ""; // the outcome of the last button press, until the server's line changes
let round = 0; // an answer to an older poll must not undo a newer one
let turningOff = false;

/** @param {Lan} lan */
const lineOf = (lan) =>
  lan.state === "on"
    ? `LAN server: http://${lan.address}:${lan.port} (${lan.interface})`
    : `LAN access is off${lan.error ? `: ${lan.error}` : ""}`;

function render() {
  // Read before hiding anything: the browser may blur a button the moment it is hidden.
  const focused = lanStatus.contains(document.activeElement) ? document.activeElement : null;
  const text = [lineOf(shown), note].filter(Boolean).join(" · ");
  // A live region: writing the same words again would announce them again.
  if (lanStatusText.textContent !== text) lanStatusText.textContent = text;
  lanCopy.hidden = !shown.manage || shown.state !== "on";
  lanOff.hidden = !shown.manage;
  lanStatus.hidden = shown.state === "off";
  if (!focused || focused.checkVisibility()) return;
  // The focused button went away: on to the drawer's own controls.
  (serverStart.disabled ? serverConfigBtn : serverStart).focus();
}

/** @param {Lan} next */
function show(next) {
  if (lineOf(next) !== lineOf(shown)) note = "";
  shown = next;
  render();
}

/** @param {string} text */
function say(text) {
  note = text;
  render();
}

async function poll() {
  const mine = ++round;
  try {
    const lan = await getJson("/api/lan");
    if (mine === round) show(lan);
  } catch {
    // The server is unreachable: the other polls say so, and the last known state stays shown.
  }
}

async function copyUrl() {
  try {
    const { url } = await getJson("/api/lan/url", { useResponseError: true });
    await navigator.clipboard.writeText(url);
    say(COPIED);
  } catch (error) {
    say(`Copy failed: ${error.message}`);
  }
}

async function turnOff() {
  if (turningOff) return;
  turningOff = true;
  let problem = "";
  try {
    await postJson("/api/lan/off", {});
  } catch (error) {
    problem = error.message;
  }
  turningOff = false;
  await poll();
  // A setting that could not be saved is the server's own line by now; anything else is said here.
  if (problem && !lineOf(shown).includes(problem)) say(`Turn off failed: ${problem}`);
}

export function initLanStatus() {
  lanCopy.addEventListener("click", () => void copyUrl());
  lanOff.addEventListener("click", () => void turnOff());
  window.addEventListener(CONFIG_SAVED_EVENT, () => void poll());
  setInterval(() => void poll(), POLL_MS);
  void poll();
}
