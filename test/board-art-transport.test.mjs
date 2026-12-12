import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { createBoardArtTransport, parseArtOrigin } from "../board-art-transport.mjs";
import { makePack } from "./board-art-fixtures.mjs";

test("origin accepts only literal HTTP(S) authorities with one optional trailing slash", () => {
  assert.equal(parseArtOrigin("https://home.example:8443/"), "https://home.example:8443");
  for (const value of [
    undefined,
    "ftp://home.example",
    "https://user@home.example",
    "https://@home.example",
    "https://home.example ",
    "https://home%2eexample",
    "http://home.example/a",
    "http://home.example/?x=1",
    "http://home.example/#frag",
    "http://home.example?",
    "http://home.example#",
    "http://home.example\\evil",
    "http://home.example/../x",
  ])
    assert.equal(parseArtOrigin(value), null);
});

test("index returns checked bytes and revision-bound indexed asset reader", async () => {
  const pack = makePack();
  const calls = [];
  const transport = createBoardArtTransport({
    artUrl: "http://home.example",
    fetchImpl: async (url, options) => {
      calls.push([url, options]);
      return url.endsWith("index.json")
        ? new Response(Uint8Array.from(pack.indexBytes), { headers: { "content-type": "application/json" } })
        : new Response(Uint8Array.from(pack.assets.get("manifest.json") ?? []), {
            headers: { "content-type": "application/json" },
          });
    },
  });
  const home = await transport.index();
  assert.equal(home.index.revision, pack.index.revision);
  assert.deepEqual(home.indexBytes, pack.indexBytes);
  home.index.revision = "0".repeat(64);
  assert.deepEqual(await home.asset("manifest.json"), { status: 200, bytes: pack.assets.get("manifest.json") });
  assert.equal(calls[1][0], `http://home.example/v1/board/${pack.index.revision}/manifest.json`);
  for (const [, options] of calls) {
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["accept-encoding"], "identity");
    assert.ok(options.signal instanceof AbortSignal);
  }
  await assert.rejects(home.asset("z/0.png"), /not indexed/);
});

test("successful JSON MIME allows bare and one case-insensitive UTF-8 charset only", async () => {
  const pack = makePack();
  for (const contentType of [
    "application/json",
    "Application/JSON",
    "Application/JSON; ChArSeT=UtF-8",
    'Application/JSON; ChArSeT="UtF-8"',
  ]) {
    const transport = createBoardArtTransport({
      artUrl: "http://home.example",
      fetchImpl: async () =>
        new Response(Uint8Array.from(pack.indexBytes), { headers: { "content-type": contentType } }),
    });
    assert.equal((await transport.index()).index.revision, pack.index.revision);
  }
  for (const contentType of [
    "application/json; charset=utf-8; charset=utf-8",
    "application/json; charset=latin1",
    "application/json; profile=x",
    "image/png",
    "",
  ]) {
    const transport = createBoardArtTransport({
      artUrl: "http://home.example",
      fetchImpl: async () =>
        new Response(Uint8Array.from(pack.indexBytes), { headers: contentType ? { "content-type": contentType } : {} }),
    });
    await assert.rejects(transport.index(), /content type/);
  }
});

test("JSON assets use JSON MIME rules and PNG assets require bare image/png", async () => {
  const pack = makePack();
  const indexResponse = () =>
    new Response(Uint8Array.from(pack.indexBytes), { headers: { "content-type": "application/json" } });
  /** @type {Array<[string, string[], string[]]>} */
  const cases = [
    [
      "a/metadata.json",
      ["application/json", "Application/JSON; ChArSeT=UtF-8", 'Application/JSON; ChArSeT="UtF-8"'],
      ["application/json; charset=utf-8; charset=UTF-8", "image/png"],
    ],
    ["a/0.png", ["image/png", "Image/PNG"], ["image/png; charset=utf-8", "application/json"]],
  ];
  for (const [path, accepted, rejected] of cases) {
    for (const contentType of accepted) {
      const transport = createBoardArtTransport({
        artUrl: "http://home.example",
        fetchImpl: async (url) =>
          url.endsWith("index.json")
            ? indexResponse()
            : new Response(Uint8Array.from(pack.assets.get(path) ?? []), { headers: { "content-type": contentType } }),
      });
      const home = await transport.index();
      assert.equal((await home.asset(path)).status, 200);
    }
    for (const contentType of rejected) {
      const transport = createBoardArtTransport({
        artUrl: "http://home.example",
        fetchImpl: async (url) =>
          url.endsWith("index.json")
            ? indexResponse()
            : new Response(Uint8Array.from(pack.assets.get(path) ?? []), { headers: { "content-type": contentType } }),
      });
      const home = await transport.index();
      await assert.rejects(home.asset(path), /content type/);
    }
  }
});

test("asset 404 and 410 statuses precede MIME validation and discard bodies", async () => {
  const pack = makePack();
  for (const status of [404, 410]) {
    let cancelled = false;
    const transport = createBoardArtTransport({
      artUrl: "http://home.example",
      fetchImpl: async (url) => {
        if (url.endsWith("index.json"))
          return new Response(Uint8Array.from(pack.indexBytes), { headers: { "content-type": "application/json" } });
        const stream = new ReadableStream({
          cancel() {
            cancelled = true;
          },
        });
        return new Response(stream, {
          status,
          headers: { "content-type": "text/plain", "content-encoding": "invalid" },
        });
      },
    });
    const home = await transport.index();
    assert.deepEqual(await home.asset("manifest.json"), { status });
    assert.equal(cancelled, true);
  }
});

test("non-200 index status is handled before MIME and success responses require valid type", async () => {
  for (const status of [201, 404, 410]) {
    const transport = createBoardArtTransport({
      artUrl: "http://home.example",
      fetchImpl: async () => new Response("error", { status }),
    });
    await assert.rejects(transport.index(), new RegExp(`Home status ${status}`));
  }
});

test("successful responses enforce identity encoding and declared and streamed limits", async () => {
  const pack = makePack();
  const tooLarge = 1024 * 1024 + 1;
  const cases = [
    () => new Response("", { headers: { "content-type": "application/json", "content-encoding": "gzip" } }),
    () =>
      new Response("", {
        headers: { "content-type": "application/json", "content-length": String(tooLarge) },
      }),
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(tooLarge));
            controller.close();
          },
        }),
        { headers: { "content-type": "application/json" } },
      ),
  ];
  for (const makeResponse of cases) {
    const transport = createBoardArtTransport({
      artUrl: "http://home.example",
      fetchImpl: async () => makeResponse(),
    });
    await assert.rejects(transport.index());
  }
  assert.ok(pack.indexBytes.length < tooLarge);
});

test("Node fetch reads Home from an ephemeral loopback origin", async (t) => {
  const pack = makePack();
  const server = createServer((request, response) => {
    if (request.url === "/v1/board/index.json") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(pack.indexBytes);
      return;
    }
    if (request.url === `/v1/board/${pack.index.revision}/manifest.json`) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(pack.assets.get("manifest.json"));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve) => server.listen({ port: 0, host: "127.0.0.1" }, () => resolve(undefined)));
  t.after(
    () =>
      new Promise((resolve, reject) =>
        server.close((error) => {
          if (error) reject(error);
          else resolve(undefined);
        }),
      ),
  );
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const transport = createBoardArtTransport({ artUrl: `http://127.0.0.1:${address.port}` });
  const home = await transport.index();
  assert.equal(home.index.revision, pack.index.revision);
  assert.deepEqual(await home.asset("manifest.json"), {
    status: 200,
    bytes: pack.assets.get("manifest.json"),
  });
});
