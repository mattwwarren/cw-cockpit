// Shared, test-only fixtures and instrumentation for B5.
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parseIndexBytes, sha256 } from "../../board-art-contract.mjs";
import { renderArtPack } from "../replay/board-render-art.mjs";

export async function parityPack() {
  if (!process.env.COCKPIT_PARITY_PACK) return renderArtPack();
  const root = await realpath(resolve(process.env.COCKPIT_PARITY_PACK));
  assert.ok(!relative(process.cwd(), root).startsWith(".."), "pack must be inside the session worktree");
  const indexBytes = await readFile(join(root, "index.json"));
  const index = parseIndexBytes(indexBytes);
  const assets = new Map();
  for (const file of index.files) {
    const path = await realpath(join(root, file.path));
    assert.ok(!relative(root, path).startsWith(".."));
    const bytes = await readFile(path);
    assert.equal(bytes.length, file.bytes);
    assert.equal(sha256(bytes), file.sha256);
    assets.set(file.path, bytes);
  }
  return { index, indexBytes, assets };
}

export async function countedCw(t, tasks = [], peek = [], status = { cockpit: { pending: 0, needs_attn: 0 } }) {
  const dir = await mkdtemp(join(tmpdir(), "cockpit-counted-cw-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = join(dir, "calls");
  const answers = {
    "dev-queue tasks --json": tasks,
    "queue peek --json": peek,
    "dev-queue status --json": status,
    "session list --json": [],
  };
  const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
  const cases = Object.entries(answers).map(
    ([command, value]) => `  ${quote(command)}) printf '%s\\n' ${quote(JSON.stringify(value))} ;;`,
  );
  const cw = `#!/bin/sh
printf '%s\\n' "$*" >> ${quote(log)}
case "$*" in
${cases.join("\n")}
  *) exit 1 ;;
esac
`;
  return {
    stubs: { cw, claude: "#!/bin/sh\necho '[]'\n" },
    calls: async () => (await readFile(log, "utf8")).trim().split("\n"),
  };
}

export async function revealBoard(page) {
  await page.keyboard.press("Control+Shift+O");
  await page.locator(".tabview.active .squad-board").waitFor();
}

export async function installBoardWorkProbe(page) {
  await page.evaluate(() => {
    const counts = { schedules: 0, canceled: 0, delivered: 0, paints: 0, largestQueue: 0 };
    Reflect.set(window, "__boardWorkCounts", counts);
    const active = new Set();
    const request = window.setTimeout;
    const cancel = window.clearTimeout;
    const fill = CanvasRenderingContext2D.prototype.fillRect;
    Reflect.set(window, "setTimeout", (fn, delay, ...args) => {
      if (typeof fn !== "function" || !new Error().stack?.includes("/board-schedule.js"))
        return request(fn, delay, ...args);
      counts.schedules++;
      const id = request(() => {
        active.delete(id);
        counts.delivered++;
        fn(...args);
      }, delay);
      active.add(id);
      counts.largestQueue = Math.max(counts.largestQueue, active.size);
      return id;
    });
    window.clearTimeout = (id) => {
      if (active.delete(id)) counts.canceled++;
      return cancel(id);
    };
    CanvasRenderingContext2D.prototype.fillRect = function (x, y, w, h) {
      if (
        this.canvas.classList?.contains("board-canvas") &&
        x === 0 &&
        y === 0 &&
        w === this.canvas.width &&
        h === this.canvas.height
      )
        counts.paints++;
      return fill.call(this, x, y, w, h);
    };
  });
  return () => page.evaluate(() => Reflect.get(window, "__boardWorkCounts"));
}
