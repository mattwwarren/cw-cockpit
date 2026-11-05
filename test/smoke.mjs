// Smoke test against a running server. Usage:
//   COCKPIT_TOKEN=x PORT=4777 node server.mjs &   then
//   COCKPIT_TOKEN=x PORT=4777 node test/smoke.mjs <8-hex-bg-session-id>
import { WebSocket } from "ws";

const PORT = process.env.PORT ?? "4777";
const TOKEN = process.env.COCKPIT_TOKEN;
const id = process.argv[2];
const base = `${process.env.COCKPIT_HOST ?? "127.0.0.1"}:${PORT}`;
const results = [];
const check = (name, ok, extra = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
};

const get = async (path) => (await fetch(`http://${base}${path}`)).status;
check("no token -> 403", (await get("/")) === 403);
check("bad token -> 403", (await get("/?t=nope")) === 403);
check("index with token -> 200", (await get(`/?t=${TOKEN}`)) === 200);
check("xterm.js with token -> 200", (await get(`/vendor/xterm.js?t=${TOKEN}`)) === 200);
const agentsRes = await fetch(`http://${base}/api/agents?t=${TOKEN}`);
const agents = await agentsRes.json();
check("/api/agents returns a list", Array.isArray(agents), `${agents.length} sessions`);

const open = (query, origin) =>
  new Promise((resolve) => {
    const ws = new WebSocket(`ws://${base}/pty?${query}`, { headers: origin ? { origin } : {} });
    ws.on("open", () => resolve(ws));
    ws.on("unexpected-response", () => resolve(null));
    ws.on("error", () => resolve(null));
  });

check("ws hostile origin rejected", (await open(`kind=claude&id=${id}&t=${TOKEN}`, "http://evil.example")) === null);
check("ws no origin rejected", (await open(`kind=claude&id=${id}&t=${TOKEN}`, undefined)) === null);
check("ws bad id rejected", (await open(`kind=claude&id=../../x&t=${TOKEN}`, `http://${base}`)) === null);
check("ws bad token rejected", (await open(`kind=claude&id=${id}&t=zzz`, `http://${base}`)) === null);

const ws = await open(`kind=claude&id=${id}&rows=30&cols=100&t=${TOKEN}`, `http://${base}`);
check("ws attach opens", ws !== null);
if (ws) {
  let bytes = 0;
  let exit = null;
  let text = "";
  ws.on("message", (d, isBinary) => {
    if (isBinary) {
      bytes += d.length;
      text += d.toString("utf8");
    } else exit = JSON.parse(d.toString());
  });
  await new Promise((r) => setTimeout(r, 4000));
  const first = bytes;
  check("received TUI bytes", first > 500, `${first} bytes`);
  check("alt-screen enabled", text.includes("\x1b[?1049h"));
  ws.send(JSON.stringify({ type: "resize", rows: 40, cols: 140 }));
  await new Promise((r) => setTimeout(r, 1500));
  check("redraw after resize", bytes > first, `${first} -> ${bytes}`);
  ws.send(JSON.stringify({ type: "input", data: "\x1a" })); // Ctrl+Z = detach
  await new Promise((r) => setTimeout(r, 2000));
  check("Ctrl+Z detaches (exit msg)", exit !== null, JSON.stringify(exit));
  ws.close();
}
const failed = results.filter((r) => !r).length;
console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
