// Acceptance criteria:
//  - On macOS, opening a terminal uses WebGL when available and its output remains readable and usable.
//  - Other platforms keep the existing WebGL attempt and DOM fallback.

import { test } from "node:test";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("a Mac terminal uses WebGL and remains interactive", async () => {
  const c = await launchCockpit({
    workspaceDirs: ["alpha"],
    electronArgs: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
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
