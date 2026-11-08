// Status colours always come with words (DESIGN.md: colour alone must not carry meaning), and
// the rail with real-shaped queue states is accessible in both colour schemes.
//
// Acceptance criteria:
//  - With cw answering from the captured fixtures, the Cockpit rail shows ticket rows in several
//    states (STOP, PEEK, live, completed ...), each with its status written out in a tag.
//  - Every client header whose lamp is not "fine" says why in words, and every lamp has a text
//    alternative for screen readers.
//  - The rail has no axe violations in light and dark; screenshots of both are for people to read.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @type {import("./flows.mjs").Cockpit} */
let c;
before(async () => {
  c = await launchCockpit({ cwFixtures: true });
  await c.page.locator("#treecollapse").click(); // the rail gets the whole height
  await c.page.locator("#cockpit summary").click();
  await until("the rail to list tickets", async () => (await c.page.locator("#list .row").count()) > 0);
});
after(async () => {
  await c?.close();
});

const railFacts = () =>
  c.page.evaluate(() => ({
    rows: [...document.querySelectorAll("#list .row")].map((row) => ({
      stripe: [...row.classList].find((name) => name.startsWith("s-")) ?? "",
      tag: row.querySelector(".tag")?.textContent?.trim() ?? "",
    })),
    clients: [...document.querySelectorAll("#list .client")].map((head) => {
      const lamp = head.querySelector(".lamp");
      const next = head.nextElementSibling;
      return {
        name: head.querySelector(".cname")?.textContent ?? "",
        lamp: lamp?.className ?? "",
        lampText: lamp?.textContent?.trim() ?? "",
        tag: head.querySelector(".tag")?.textContent?.trim() ?? "",
        why: next?.classList.contains("whyline") ? (next.textContent ?? "").trim() : "",
      };
    }),
  }));

test("every ticket row writes its status out, and the states shown include warning and error kinds", async () => {
  const facts = await railFacts();
  assert.ok(facts.rows.length >= 3, `rows: ${JSON.stringify(facts.rows)}`);
  for (const row of facts.rows) assert.notEqual(row.tag, "", `a ${row.stripe} row has no status text`);
  const stripes = new Set(facts.rows.map((row) => row.stripe));
  assert.ok(stripes.has("s-bad") || stripes.has("s-warn"), `only ${[...stripes]} states in the fixtures`);
});

test("a client lamp that is not fine says why in words, and every lamp has a text alternative", async () => {
  const { clients } = await railFacts();
  assert.ok(clients.length >= 1);
  for (const client of clients) {
    assert.notEqual(client.lampText, "", `lamp of ${client.name} has no text alternative`);
    if (client.lampText !== "fine") {
      assert.ok(
        client.tag || client.why,
        `${client.name} has a ${client.lampText} lamp and no words: ${JSON.stringify(client)}`,
      );
    }
  }
});

for (const scheme of /** @type {const} */ (["light", "dark"])) {
  test(`${scheme}: the rail with queue states has no accessibility violations`, async () => {
    await c.page.emulateMedia({ colorScheme: scheme });
    // The rail is a short scroll area: shoot it from the top of the queue, then 1 and 2 pages down.
    for (const page of [0, 1, 2]) {
      await c.page.locator("#cockpit").evaluate((node, n) => {
        const list = node.querySelector("#list");
        node.scrollTop = (list instanceof HTMLElement ? list.offsetTop : 0) + n * 300;
      }, page);
      await c.shot(`rail-${scheme}-${page}`);
    }
    await assertAccessible(c.page, "rail");
  });
}
