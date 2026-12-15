import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, rename, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { cacheError, identityOf, sameIdentity, syncCacheDirectory } from "./board-art-cache-fs.mjs";
import { errCode } from "./errors.mjs";

const WAIT_MS = 10,
  MAX_DISCOVERY = 4096;
const token = () => randomBytes(16).toString("hex");
const delay = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function ensureDirectory(/** @type {string} */ path) {
  try {
    await mkdir(path, { mode: 0o700 });
    await syncCacheDirectory(join(path, ".."));
  } catch (error) {
    if (errCode(error) !== "EEXIST") throw error;
  }
  const stat = await lstat(path, { bigint: true });
  const uid = typeof process.getuid === "function" ? BigInt(process.getuid()) : stat.uid;
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || (Number(stat.mode) & 0o777) !== 0o700)
    throw cacheError("storage", "unsafe transaction namespace");
  return identityOf(stat);
}
export async function verifyDirectory(/** @type {string} */ path, /** @type {{dev:string,ino:string}} */ expected) {
  const stat = await lstat(path, { bigint: true });
  const uid = typeof process.getuid === "function" ? BigInt(process.getuid()) : stat.uid;
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.uid !== uid ||
    (Number(stat.mode) & 0o777) !== 0o700 ||
    !sameIdentity(identityOf(stat), expected)
  )
    throw cacheError("storage", "transaction directory identity changed");
}
export async function readOwner(/** @type {string} */ claimPath, /** @type {{dev:string,ino:string}} */ expected) {
  const claimStat = await lstat(claimPath, { bigint: true });
  if (!claimStat.isDirectory() || claimStat.isSymbolicLink() || !sameIdentity(identityOf(claimStat), expected))
    throw cacheError("storage", "transaction claim identity changed");
  const entries = await readdir(claimPath);
  if (entries.length > 3) throw cacheError("storage", "transaction claim exceeds entry bound");
  const owners = entries.filter((name) => /^\.cw-owner-(\d+)\.([a-f0-9]{32})$/.test(name));
  if (
    owners.length !== 1 ||
    entries.some((name) => name !== owners[0] && name !== ".cw-next" && name !== ".cw-released")
  )
    throw cacheError("storage", "malformed transaction claim");
  const match = /^\.cw-owner-(\d+)\.([a-f0-9]{32})$/.exec(owners[0]);
  const pid = Number(match?.[1]);
  if (!Number.isSafeInteger(pid) || pid < 1) throw cacheError("storage", "invalid transaction PID");
  const ownerPath = join(claimPath, owners[0]);
  const ownerStat = await lstat(ownerPath, { bigint: true });
  if (
    !ownerStat.isDirectory() ||
    ownerStat.isSymbolicLink() ||
    ownerStat.uid !== claimStat.uid ||
    (Number(ownerStat.mode) & 0o777) !== 0o700
  )
    throw cacheError("storage", "invalid transaction owner marker");
  let released = false;
  try {
    const proof = await lstat(join(claimPath, ".cw-released"), { bigint: true });
    if (
      !proof.isDirectory() ||
      proof.isSymbolicLink() ||
      proof.uid !== claimStat.uid ||
      (Number(proof.mode) & 0o777) !== 0o700
    )
      throw cacheError("storage", "invalid transaction release proof");
    released = true;
  } catch (error) {
    if (errCode(error) !== "ENOENT") throw error;
  }
  return { pid, token: /** @type {string} */ (match?.[2]), identity: identityOf(claimStat), released };
}
/** @param {string} path @param {{pid:number,token:string,identity:{dev:string,ino:string}}} expected */
export async function verifyClaim(path, expected) {
  const owner = await readOwner(path, expected.identity);
  if (owner.pid !== expected.pid || owner.token !== expected.token)
    throw cacheError("storage", "transaction claim owner changed");
  return owner;
}
async function readSuccessor(/** @type {string} */ slot, /** @type {string} */ claimsRoot) {
  const reference = join(slot, "claim");
  const slotEntries = await readdir(slot);
  if (slotEntries.length > 1 || slotEntries.some((name) => name !== "claim"))
    throw cacheError("storage", "successor slot contains unexpected entries");
  if (!slotEntries.length) return null;
  let refStat;
  try {
    refStat = await lstat(reference, { bigint: true });
  } catch (error) {
    if (errCode(error) === "ENOENT") return null;
    throw error;
  }
  if (!refStat.isDirectory() || refStat.isSymbolicLink() || (Number(refStat.mode) & 0o777) !== 0o700)
    throw cacheError("storage", "invalid successor reference");
  const entries = await readdir(reference);
  if (entries.length !== 1) throw cacheError("storage", "malformed successor reference");
  const match = /^\.cw-ref-(\d+)\.([a-f0-9]{32})\.([0-9]{1,40})\.([0-9]{1,40})$/.exec(entries[0]);
  if (!match) throw cacheError("storage", "malformed successor identity");
  const pid = Number(match[1]);
  if (!Number.isSafeInteger(pid) || pid < 1) throw cacheError("storage", "invalid successor PID");
  const identity = { dev: match[3], ino: match[4] };
  const path = join(claimsRoot, `.cw-owner-${pid}.${match[2]}`);
  const claim = await readOwner(path, identity);
  if (claim.pid !== pid || claim.token !== match[2]) throw cacheError("storage", "successor reference mismatch");
  const refAfter = await lstat(reference, { bigint: true });
  if (!sameIdentity(identityOf(refStat), identityOf(refAfter)))
    throw cacheError("storage", "successor reference changed");
  return { ...claim, path };
}
export async function readAnchor(/** @type {string} */ claimsRoot) {
  const allNames = await readdir(claimsRoot);
  if (allNames.length > MAX_DISCOVERY) throw cacheError("storage", "transaction namespace exceeds scan bound");
  const names = allNames.filter((name) => name.startsWith(".cw-anchor-"));
  const anchors = [];
  for (const name of names) {
    const match = /^\.cw-anchor-(\d{20})$/.exec(name);
    if (!match) throw cacheError("storage", "malformed transaction anchor name");
    const path = join(claimsRoot, name);
    const stat = await lstat(path, { bigint: true });
    const uid = typeof process.getuid === "function" ? process.getuid() : Number(stat.uid);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      Number(stat.uid) !== uid ||
      (Number(stat.mode) & 0o777) !== 0o700
    )
      throw cacheError("storage", "invalid transaction anchor");
    const entries = await readdir(path);
    if (entries.length !== 1) throw cacheError("storage", "malformed transaction anchor");
    const record = /^\.cw-anchor-record-(\d+)\.([a-f0-9]{32})\.([0-9]{1,40})\.([0-9]{1,40})$/.exec(entries[0]);
    if (!record) throw cacheError("storage", "malformed transaction anchor record");
    const sequence = Number(match[1]);
    const pid = Number(record[1]);
    if (!Number.isSafeInteger(sequence) || !Number.isSafeInteger(pid) || pid < 1)
      throw cacheError("storage", "invalid transaction anchor fields");
    const identity = { dev: record[3], ino: record[4] };
    const ownerPath = join(claimsRoot, `.cw-owner-${pid}.${record[2]}`);
    const recordStat = await lstat(join(path, entries[0]), { bigint: true });
    if (
      !recordStat.isDirectory() ||
      recordStat.isSymbolicLink() ||
      Number(recordStat.uid) !== uid ||
      (Number(recordStat.mode) & 0o777) !== 0o700
    )
      throw cacheError("storage", "invalid transaction anchor record");
    const after = await lstat(path, { bigint: true });
    if (!sameIdentity(identityOf(stat), identityOf(after))) throw cacheError("storage", "transaction anchor changed");
    anchors.push({
      sequence,
      ownerPath,
      ownerIdentity: identity,
      pid,
      token: record[2],
      path,
      identity: identityOf(stat),
    });
  }
  anchors.sort((a, b) => b.sequence - a.sequence);
  if (anchors.length > 1 && anchors[0].sequence === anchors[1].sequence)
    throw cacheError("storage", "conflicting transaction anchors");
  const newest = anchors[0];
  if (!newest) return null;
  const owner = await readOwner(newest.ownerPath, newest.ownerIdentity);
  if (owner.pid !== newest.pid || owner.token !== newest.token)
    throw cacheError("storage", "transaction anchor owner mismatch");
  return { ...newest, owner: { ...owner, path: newest.ownerPath } };
}
async function anchorMoved(/** @type {string} */ claimsRoot, /** @type {any} */ anchor) {
  const latest = await readAnchor(claimsRoot);
  if (!anchor) return Boolean(latest);
  return !latest || latest.path !== anchor.path || !sameIdentity(latest.identity, anchor.identity);
}
/** @param {string} root @param {{deadline:number,probe?:(pid:number)=>void,now:()=>number,testHooks?:{beforeRelease?:()=>Promise<void>|void,onBoundary?:(event:any)=>Promise<void>|void}}} options */
export async function acquireClaim(root, options) {
  /** @type {(phase:string,boundary:string,target:string,identity:{dev:string,ino:string})=>Promise<void>|void|undefined} */
  const hit = (phase, boundary, target, identity) =>
    options.testHooks?.onBoundary?.({ phase, boundary, target, identity, occurrence: 1 });
  const claimsRoot = join(root, ".cw-claims");
  await ensureDirectory(claimsRoot);
  const genesis = join(claimsRoot, ".cw-genesis");
  await ensureDirectory(genesis);
  const genesisNext = join(genesis, ".cw-next");
  await ensureDirectory(genesisNext);
  for (;;) {
    if (options.now() >= options.deadline) throw cacheError("transaction-timeout", "transaction acquisition timed out");
    const anchor = await readAnchor(claimsRoot);
    let predecessor = anchor?.owner ?? null;
    let slot = predecessor ? join(predecessor.path, ".cw-next") : genesisNext;
    let slotIdentity;
    try {
      slotIdentity = await ensureDirectory(slot);
    } catch (error) {
      if (await anchorMoved(claimsRoot, anchor)) continue;
      throw error;
    }
    let successor;
    try {
      successor = await readSuccessor(slot, claimsRoot);
    } catch (error) {
      if (await anchorMoved(claimsRoot, anchor)) continue;
      throw error;
    }
    let stale = false;
    while (successor) {
      predecessor = successor;
      slot = join(predecessor.path, ".cw-next");
      try {
        slotIdentity = await ensureDirectory(slot);
      } catch (error) {
        if (await anchorMoved(claimsRoot, anchor)) {
          stale = true;
          break;
        }
        throw error;
      }
      try {
        successor = await readSuccessor(slot, claimsRoot);
      } catch (error) {
        if (await anchorMoved(claimsRoot, anchor)) {
          stale = true;
          break;
        }
        throw error;
      }
      if (!successor && anchor) {
        const latestAnchor = await readAnchor(claimsRoot);
        if (!latestAnchor || !sameIdentity(latestAnchor.identity, anchor.identity)) stale = true;
      }
      if (stale) break;
    }
    if (stale) continue;
    let mayAdvance = predecessor === null;
    if (predecessor) {
      if (predecessor.released) mayAdvance = true;
      else {
        let dead = false;
        await hit("claim-probe", "before", predecessor.path, predecessor.identity);
        try {
          options.probe ? options.probe(predecessor.pid) : process.kill(predecessor.pid, 0);
        } catch (error) {
          dead = errCode(error) === "ESRCH";
        }
        await hit("claim-probe", "after", predecessor.path, predecessor.identity);
        let after;
        try {
          after = await verifyClaim(predecessor.path, predecessor);
          await verifyDirectory(slot, slotIdentity);
        } catch (error) {
          if (await anchorMoved(claimsRoot, anchor)) continue;
          throw error;
        }
        const nowSuccessor = await readSuccessor(slot, claimsRoot);
        if (nowSuccessor) continue;
        if (after.released || dead) mayAdvance = true;
      }
    }
    if (mayAdvance) {
      const myToken = token();
      const namespace = `.cw-owner-${process.pid}.${myToken}`;
      const claimPath = join(claimsRoot, namespace);
      const stage = join(claimsRoot, `.cw-stage-${process.pid}.${myToken}`);
      const refStage = join(claimsRoot, `.cw-ref-stage-${myToken}`);
      try {
        if (predecessor) {
          try {
            await verifyClaim(predecessor.path, predecessor);
          } catch (error) {
            if (await anchorMoved(claimsRoot, anchor)) continue;
            throw error;
          }
        }
        await verifyDirectory(slot, slotIdentity);
        if (await readSuccessor(slot, claimsRoot)) continue;
        await mkdir(stage, { mode: 0o700 });
        await mkdir(join(stage, `.cw-owner-${process.pid}.${myToken}`), { mode: 0o700 });
        await mkdir(join(stage, ".cw-next"), { mode: 0o700 });
        await syncCacheDirectory(stage);
        if (options.now() >= options.deadline)
          throw cacheError("transaction-timeout", "transaction acquisition timed out");
        await rename(stage, claimPath);
        await syncCacheDirectory(claimsRoot);
        const identity = identityOf(await lstat(claimPath, { bigint: true }));
        await mkdir(refStage, { mode: 0o700 });
        await mkdir(join(refStage, `.cw-ref-${process.pid}.${myToken}.${identity.dev}.${identity.ino}`), {
          mode: 0o700,
        });
        await syncCacheDirectory(refStage);
        try {
          await rename(refStage, join(slot, "claim"));
        } catch (error) {
          if (errCode(error) === "EEXIST") {
            await removeReference(refStage);
            continue;
          }
          throw error;
        }
        await syncCacheDirectory(slot);
        await hit("successor-publication", "after-sync", slot, slotIdentity);
        await verifyDirectory(slot, slotIdentity);
        const observed = await readSuccessor(slot, claimsRoot);
        if (!observed || !sameIdentity(observed.identity, identity))
          throw cacheError("storage", "published successor reference changed");
        const claim = makeClaim(claimPath, identity, process.pid, myToken, options);
        return claim;
      } catch (error) {
        await removeReference(refStage).catch(() => {});
        await removeStagedClaim(stage).catch(() => {});
        if (await anchorMoved(claimsRoot, anchor)) continue;
        if (errCode(error) === "EEXIST") continue;
        if (errCode(error) === "BOARD_ART_CACHE_UNAVAILABLE") throw error;
        throw cacheError("storage", "transaction claim publication failed", error);
      }
    }
    if (options.now() >= options.deadline) throw cacheError("transaction-timeout", "transaction acquisition timed out");
    await delay(WAIT_MS);
  }
}
async function removeReference(/** @type {string} */ path) {
  for (const entry of await readdir(path)) await rmdir(join(path, entry));
  await rmdir(path);
}
async function removeStagedClaim(/** @type {string} */ path) {
  for (const entry of await readdir(path)) {
    const child = join(path, entry);
    if (entry === ".cw-next") {
      for (const nested of await readdir(child)) await rmdir(join(child, nested));
      await rmdir(child);
    } else await rmdir(child);
  }
  await rmdir(path);
}
/** @param {string} path @param {{dev:string,ino:string}} identity @param {number} pid @param {string} ownerToken @param {Parameters<typeof acquireClaim>[1]} options */
function makeClaim(path, identity, pid, ownerToken, options) {
  let released = false;
  return {
    pid,
    token: ownerToken,
    path,
    ownerPath: path,
    identity,
    async release() {
      if (released) return;
      await options.testHooks?.beforeRelease?.();
      await verifyClaim(path, { pid, token: ownerToken, identity });
      const proof = join(path, ".cw-released");
      await syncCacheDirectory(path);
      await verifyDirectory(path, identity);
      try {
        await mkdir(proof, { mode: 0o700 });
      } catch (error) {
        if (errCode(error) !== "EEXIST") throw error;
      }
      const proofStat = await lstat(proof, { bigint: true });
      if (!proofStat.isDirectory() || proofStat.isSymbolicLink() || (Number(proofStat.mode) & 0o777) !== 0o700)
        throw cacheError("storage", "transaction release proof changed");
      try {
        await syncCacheDirectory(path);
      } catch (error) {
        // A successor may retire this claim as soon as it sees the proof. Its
        // compaction syncs the claim before moving it, so a missing path here
        // means the proof has already been made durable by that successor.
        if (errCode(error) !== "ENOENT") throw error;
        let missing = false;
        try {
          await lstat(path);
        } catch (check) {
          if (errCode(check) !== "ENOENT") throw check;
          missing = true;
        }
        if (!missing) throw error;
      }
      released = true;
    },
    async verify() {
      const observed = await verifyClaim(path, { pid, token: ownerToken, identity });
      return !observed.released;
    },
  };
}
export function namespaceOf(/** @type {{path:string}} */ claim) {
  return claim.path.slice(claim.path.lastIndexOf("/") + 1);
}
export async function retireOwner(
  /** @type {string} */ claimsRoot,
  /** @type {string} */ path,
  /** @type {any} */ owner,
) {
  const retired = join(
    claimsRoot,
    `.cw-retired-${owner.pid}.${owner.token}.${owner.identity.dev}.${owner.identity.ino}`,
  );
  await verifyClaim(path, owner);
  await verifyDirectory(path, owner.identity);
  await rename(path, retired);
  await syncCacheDirectory(claimsRoot);
  return retired;
}
