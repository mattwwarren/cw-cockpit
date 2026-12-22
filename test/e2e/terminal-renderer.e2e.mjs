// Acceptance criteria:
//  - On macOS, opening a terminal uses WebGL when available and its output remains readable and usable.
//  - Other platforms keep the existing WebGL attempt and DOM fallback.
//  - Where WebGL is unavailable (GPU and software rasterizer disabled by switch), a terminal draws with
//    the DOM renderer, and typing and output work.

import assert from "node:assert/strict";
import { test } from "node:test";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

// Software WebGL, so a machine without a GPU has it too.
const SOFTWARE_WEBGL = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const NO_WEBGL = [...SOFTWARE_WEBGL, "--disable-gpu", "--disable-software-rasterizer"];

const hasWebgl2 = (/** @type {import("./flows.mjs").Cockpit} */ c) =>
  c.page.evaluate(() => document.createElement("canvas").getContext("webgl2") !== null);

test("a Mac terminal uses WebGL and remains interactive", async () => {
  const c = await launchCockpit({
    workspaceDirs: ["alpha"],
    electronArgs: SOFTWARE_WEBGL,
  });
  try {
    await c.page.evaluate(() => {
      Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
    });
    const row = c.page.locator("#treelist .noderow").filter({ has: c.page.locator(".nname", { hasText: "alpha" }) });
    await row.locator(".node").dblclick();
    await c.page.locator(".tabview.active .pane.focused .xterm").first().waitFor();

    const host = c.page.locator(".tabview.active .pane.focused .phost");
    await until(
      "the Mac pane to initialize its WebGL renderer",
      async () => (await host.getAttribute("data-renderer")) === "webgl",
    );
    await c.waitForTerminal(/\S/);

    await c.page.locator(".tabview.active .pane.focused .xterm").click();
    await c.page.keyboard.type("printf 'MAC-WEBGL-RENDERER-OK AgIl|gjpqy\\n'\n");
    await c.waitForTerminal(/MAC-WEBGL-RENDERER-OK AgIl\|gjpqy/);
    await c.shot("mac-webgl-renderer");
  } finally {
    await c.close();
  }
});

test("without WebGL a terminal draws with the DOM renderer and remains interactive", async () => {
  // Control: a machine may have no WebGL to begin with. With only the software switches there is a
  // context, so in the launch below it is the two disabling switches that take it away.
  const control = await launchCockpit({ electronArgs: SOFTWARE_WEBGL });
  try {
    assert.equal(await hasWebgl2(control), true, "the software switches alone give a WebGL2 context");
  } finally {
    await control.close();
  }

  const c = await launchCockpit({ workspaceDirs: ["alpha"], electronArgs: NO_WEBGL });
  try {
    assert.equal(await hasWebgl2(c), false, "the page can get no WebGL2 context");
    await openShell(c, "alpha");
    const pane = c.page.locator(".tabview.active .pane.focused");
    assert.equal(await pane.locator(".phost").getAttribute("data-renderer"), "dom");

    await pane.locator(".xterm").click();
    await c.page.keyboard.type("echo DOM-RENDERER-$((40 + 2))-OK\n");
    await c.waitForTerminal(/DOM-RENDERER-42-OK/);
    await until("the output to be drawn as DOM rows", async () =>
      ((await pane.locator(".xterm-rows").textContent()) ?? "").includes("DOM-RENDERER-42-OK"),
    );
    await c.shot("dom-renderer");
  } finally {
    await c.close();
  }
});
