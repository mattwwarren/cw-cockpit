// Writes public/lib/shortcut-ids.js and the id list in config.schema.json from the shortcut registry. Run it
// after adding, removing or reordering a SHORTCUTS entry; test/shortcut-ids.test.mjs fails until you do.
import { readFileSync, writeFileSync } from "node:fs";
import { SHORTCUTS } from "../public/lib/shortcuts.js";
import { renderSchemaIds, renderShortcutIds } from "./lib/shortcut-ids.mjs";

const ids = SHORTCUTS.map((s) => s.id);
const schema = new URL("../config.schema.json", import.meta.url);
writeFileSync(new URL("../public/lib/shortcut-ids.js", import.meta.url), renderShortcutIds(ids));
writeFileSync(schema, renderSchemaIds(readFileSync(schema, "utf8"), ids));
