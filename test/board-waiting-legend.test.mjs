import assert from "node:assert/strict";
import { test } from "node:test";
import { createLegendRoll } from "../public/lib/board/legend.js";
import { createBoardStep } from "../public/lib/board/step.js";
import { createWaitLedger, validateTick, waitThreshold } from "../public/lib/board/waiting.js";
import { board, clock, ticket } from "./board-fixtures.mjs";

test("wait ledger stamps pending stages and classifies exact threshold", () => {
  const ledger = createWaitLedger();
  ledger.commit([ticket({ status: "pending", stage: "impl" })], 0, 150, true);
  assert.deepEqual(ledger.get('["63","cockpit"]'), { kind: "transit", since: 0 });
  ledger.commit([ticket({ status: "pending", stage: "impl" })], 150, 150);
  assert.equal(ledger.get('["63","cockpit"]').kind, "backlog");
  assert.deepEqual(ledger.previousBacklog(), [{ key: '["63","cockpit"]', ticketId: "63", client: "cockpit" }]);
  assert.equal(waitThreshold(149), 150);
  assert.equal(waitThreshold(150), 151);
});

test("eggs and non-pending tickets retain exact settled wait records", () => {
  const ledger = createWaitLedger();
  ledger.commit(
    [ticket({ status: "pending", stage: "plan" }), ticket({ ticketId: "g", status: "awaiting_operator_signoff" })],
    1,
    150,
    true,
  );
  assert.equal(ledger.get('["63","cockpit"]').kind, "egg");
  assert.deepEqual(ledger.get('["g","cockpit"]'), { kind: "none", since: null });
});

test("legend setdefault precedes pruning and reads clamp age", () => {
  const roll = createLegendRoll();
  const event = { type: "departed", ticketId: "63", client: "cockpit", tier: 4, terminalStatus: "completed" };
  roll.commit([event], [{ key: '["63","cockpit"]', x: 120 }], 0);
  assert.equal(roll.read(90)[0].ageFraction, 1);
  roll.commit([event], [], 91);
  assert.deepEqual(roll.read(91), []);
  roll.commit([event], [], 92);
  assert.equal(roll.read(92)[0].at, 92);
  assert.equal(roll.read(92)[0].x, 340);
});

test("stage changes restart pending stamps and invalid tick overrides fail", () => {
  const ledger = createWaitLedger();
  ledger.commit([ticket({ status: "pending", stage: "impl" })], 12, 150, true);
  ledger.commit([ticket({ status: "pending", stage: "review" })], 20, 150);
  assert.deepEqual(ledger.get('["63","cockpit"]'), { kind: "transit", since: 20 });
  for (const invalid of [0, -1, Infinity, NaN, "30"]) assert.throws(() => validateTick(invalid), RangeError);
  for (const valid of [0.1, 30, 300]) assert.doesNotThrow(() => validateTick(valid));
});

test("sampling holds settled transit through threshold until a contiguous commit", () => {
  const time = clock(0),
    step = createBoardStep({ now: time.now });
  const first = step.advance({
    requestOrdinal: 1,
    board: board({ sequence: 1, at: 10, tickets: [ticket({ status: "pending", stage: "impl" })] }),
  });
  const key = '["63","cockpit"]';
  time.set(151);
  assert.deepEqual(step.sample().waitByKey.get(key), { kind: "transit", since: 0 });
  const second = step.advance({
    requestOrdinal: 2,
    board: board({ sequence: 2, at: 20, tickets: [ticket({ status: "pending", stage: "impl" })] }),
  });
  assert.equal(second.kind, "transition");
  assert.deepEqual(second.transition.previousBacklog, []);
  assert.deepEqual(second.transition.currentBacklog, [{ key, ticketId: "63", client: "cockpit" }]);
  assert.deepEqual(second.frame.waitByKey.get(key), { kind: "backlog", since: 0 });
  assert.deepEqual(first.frame.waitByKey.get(key), { kind: "transit", since: 0 });
});

test("legend uses prior visible x and keeps inclusive 90-second age", () => {
  const roll = createLegendRoll();
  const event = { type: "departed", ticketId: "x", client: "c", tier: 2, terminalStatus: "completed" };
  roll.commit([event], [{ key: '["x","c"]', x: 170 }], 10);
  assert.equal(roll.read(55)[0].ageFraction, 0.5);
  assert.equal(roll.read(100)[0].x, 170);
  assert.equal(roll.read(100.001).length, 0);
});
