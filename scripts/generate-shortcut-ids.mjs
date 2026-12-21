// Writes public/lib/shortcut-ids.js from the shortcut registry. Run it after adding, removing or
// reordering a SHORTCUTS entry; test/shortcut-ids.test.mjs fails until you do.
import { writeFileSync } from "node:fs";
import { SHORTCUTS } from "../public/lib/shortcuts.js";
import { renderShortcutIds } from "./lib/shortcut-ids.mjs";

writeFileSync(new URL("../public/lib/shortcut-ids.js", import.meta.url), renderShortcutIds(SHORTCUTS.map((s) => s.id)));
