export async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  // The render-lifecycle e2e also imports artDouble in Chromium.
  const { default: assert } = await import("node:assert/strict");
  assert.fail("Board art did not settle");
}

export function artDouble({ index, assets }) {
  const counts = { requests: [], decode: 0, aborted: 0, closed: 0 };
  const held = [];
  let holdDecode = false;
  let miss = null;
  return {
    counts,
    held,
    holdDecode: (hold) => {
      holdDecode = hold;
    },
    miss: (path) => {
      miss = path;
    },
    async fetchArt(url, { signal }) {
      const path = new URL(url, "http://localhost").pathname.split("/").slice(3).join("/");
      counts.requests.push(path);
      signal.addEventListener("abort", () => counts.aborted++, { once: true });
      if (path === "index.json") return Response.json(index);
      const [revision, ...parts] = path.split("/");
      const name = parts.join("/");
      if (revision !== index.revision || name === miss || !assets.has(name)) return new Response("", { status: 404 });
      return new Response(assets.get(name), {
        headers: { "content-type": name.endsWith(".png") ? "image/png" : "application/json" },
      });
    },
    async decode(blob) {
      counts.decode++;
      const view = new DataView(await blob.arrayBuffer());
      const bitmap = {
        width: view.getUint32(16),
        height: view.getUint32(20),
        close() {
          counts.closed++;
        },
      };
      if (holdDecode) await new Promise((resolve) => held.push(resolve));
      return bitmap;
    },
  };
}
