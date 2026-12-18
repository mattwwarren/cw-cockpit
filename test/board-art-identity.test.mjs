import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { bindArtIdentity, cosmeticSha256 } from "../public/lib/board/art-identity.js";
import { idleIdentityBytes } from "../public/lib/board/idle.js";

test("family and idle identities match independent SHA-256 digests and exact modulo", async () => {
  const families = Array.from({ length: 61 }, (_, i) => String(i));
  const digest = (bytes) => createHash("sha256").update(bytes).digest();
  const leadingZero = Array.from({ length: 4096 }, (_, i) => String(i)).find((id) => digest(`π:${id}`)[0] === 0);
  assert.ok(leadingZero);
  for (const [client, id] of [
    ["π", leadingZero],
    ["🧭", "稿"],
    ["same", "x".repeat(160)],
  ]) {
    const value = digest(`${client}:${id}`).readBigUInt64BE();
    const expected = families[Number(value % BigInt(families.length))];
    for (const hash of [cosmeticSha256, undefined]) {
      const result = await bindArtIdentity(client, id, families, hash);
      assert.equal(result.family, expected);
      assert.equal(result.alias, digest(`${client}:${id}`).subarray(0, 8).toString("hex"));
      assert.deepEqual(Buffer.from(result.idleDigest), digest(idleIdentityBytes(client, id)));
    }
  }
});
