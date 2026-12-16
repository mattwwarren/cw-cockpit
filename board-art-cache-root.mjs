import { lstat, mkdir, opendir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { sha256 } from "./board-art-contract.mjs";
import { parseArtOrigin } from "./board-art-transport.mjs";
import { errCode } from "./errors.mjs";

/** @typedef {{canonicalOrigin:string,path:string}} BoardArtRoot */
/** @typedef {{dev:string,ino:string}} Identity */
/** @typedef {Error & {code:string,reason:string,callbackError?:unknown,finalizationError?:Error}} CacheError */

/** @param {import('node:fs').BigIntStats} stat @returns {Identity} */
export const identityOf = (stat) => ({ dev: stat.dev.toString(), ino: stat.ino.toString() });
/** @param {Identity|null|undefined} a @param {Identity|null|undefined} b */
export const sameIdentity = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino;
export const INITIAL_INTENT_STAGE = ".cw-intent-building-unit";
export const RETIRED_CLAIM_PROOF = ".cw-retire-proof-";
export const RETIRED_CLAIM_RECORD = ".cw-retire-record-";

/** @param {string} path @param {Identity} [expected] */
export async function existingDirectory(path, expected) {
  const stat = await lstat(path, { bigint: true });
  const identity = identityOf(stat);
  const uid = BigInt(process.geteuid?.() ?? Number(stat.uid));
  if (
    !stat.isDirectory() ||
    stat.uid !== uid ||
    (stat.mode & 0o7777n) !== 0o700n ||
    (expected && !sameIdentity(identity, expected))
  )
    throw cacheError("storage", "cache coordination directory identity or mode changed");
  return identity;
}

/** @param {string} path @param {Identity} identity @param {string} name */
export async function readAnchorRecord(path, identity, name) {
  await verifyDirectory(path, identity);
  const entries = await directoryNames(path, 1);
  const record = /^\.cw-anchor-record-(\d+)\.([a-f0-9]{32})\.([0-9]{1,40})\.([0-9]{1,40})$/.exec(entries[0]);
  const sequence = Number(name.slice(".cw-anchor-".length));
  const pid = Number(record?.[1]);
  if (!record || !Number.isSafeInteger(sequence) || !Number.isSafeInteger(pid) || pid < 1)
    throw cacheError("storage", "invalid transaction anchor fields");
  const recordIdentity = await existingDirectory(join(path, entries[0]));
  await verifyDirectory(path, identity);
  return {
    sequence,
    recordIdentity,
    owner: { pid, token: record[2], identity: { dev: record[3], ino: record[4] } },
  };
}
/** @param {string} path @param {Identity} expected */
export async function verifyDirectory(path, expected) {
  await existingDirectory(path, expected);
}

/** @param {string} path @param {Identity} [expected] */
export async function optionalDirectory(path, expected) {
  try {
    return await existingDirectory(path, expected);
  } catch (error) {
    if (errCode(error) === "ENOENT") return null;
    throw error;
  }
}

/** Recheck a previously captured directory and its recorded enclosing directories.
 * @param {string} path @param {Map<string,Identity>} directories
 */
export async function verifyDirectoryChain(path, directories) {
  const chain = [];
  for (let current = path; directories.has(current); current = dirname(current)) chain.push(current);
  for (const current of chain.reverse())
    await verifyDirectory(current, /** @type {Identity} */ (directories.get(current)));
}

/** @param {string} from @param {string} to @param {Map<string,Identity>} entries */
export async function moveVerifiedDirectory(from, to, entries) {
  await verifyDirectoryChain(dirname(to), entries);
  const owned = [...entries].filter(([path]) => path === from || path.startsWith(`${from}/`));
  for (const [path] of owned) await verifyDirectoryChain(path, entries);
  if (await optionalDirectory(to)) throw cacheError("storage", "cache directory move destination is occupied");
  await rename(from, to);
  for (const [path, identity] of owned) {
    entries.delete(path);
    entries.set(to + path.slice(from.length), identity);
  }
}

/** Make an empty proof directory whose final name carries its creation identity.
 * @param {string} parent @param {Identity} identity @param {string} prefix @param {string} [suffix] @param {(path:string,identity:Identity)=>Promise<void>|void} [beforeBind]
 */
export async function createIdentityMarker(parent, identity, prefix, suffix = "", beforeBind) {
  const building = join(parent, ".cw-marker-building");
  await verifyDirectory(parent, identity);
  await mkdir(building, { mode: 0o700 });
  const marker = await existingDirectory(building);
  await beforeBind?.(building, marker);
  const published = join(parent, prefix + encodeStageIdentities([marker]) + suffix);
  await moveVerifiedDirectory(
    building,
    published,
    new Map([
      [parent, identity],
      [building, marker],
    ]),
  );
  return published;
}

/** Encode creation identities in the stage name so proof is retained until its final removal.
 * @param {Identity[]} identities
 */
export function encodeStageIdentities(identities) {
  const bytes = Buffer.alloc(identities.length * 16);
  for (const [index, { dev, ino }] of identities.entries()) {
    bytes.writeBigUInt64BE(BigInt(dev), index * 16);
    bytes.writeBigUInt64BE(BigInt(ino), index * 16 + 8);
  }
  return bytes.toString("base64url");
}

/** @param {string} encoded */
export function decodeStageIdentities(encoded) {
  const bytes = Buffer.from(encoded, "base64url");
  if (!bytes.length || bytes.length > 144 || bytes.length % 16 !== 0 || bytes.toString("base64url") !== encoded)
    throw cacheError("storage", "invalid claim stage identity proof");
  const identities = [];
  for (let offset = 0; offset < bytes.length; offset += 16)
    identities.push({
      dev: bytes.readBigUInt64BE(offset).toString(),
      ino: bytes.readBigUInt64BE(offset + 8).toString(),
    });
  return identities;
}

/** @param {string} path @param {number} limit */
export async function directoryNames(path, limit) {
  const names = [];
  for await (const entry of await opendir(path)) {
    if (names.length >= limit || Buffer.byteLength(entry.name) > 255)
      throw cacheError("storage", "cache directory exceeds scan bound");
    names.push(entry.name);
  }
  return names;
}

/** @param {string} claims @param {()=>Promise<void>} sync @param {(path:string,identity:Identity)=>Promise<void>|void} [beforeRead] */
export async function initialIntentStages(claims, sync, beforeRead) {
  const identity = await existingDirectory(claims);
  for (let attempt = 0; attempt < 8; attempt++) {
    const paths = [];
    let disappeared = false;
    const names = await directoryNames(claims, 4096);
    if (names.some((name) => name.startsWith(RETIRED_CLAIM_RECORD) || name.startsWith(".cw-retire-start-")))
      throw cacheError("storage", "unbound claim retirement evidence");
    const stages = new Map();
    for (const name of names) {
      const match = /^\.cw-stage-(?:building-)?([1-9]\d*\.[a-f0-9]{32})\.[A-Za-z0-9_-]{43,171}$/.exec(name);
      if (match?.[0] === name && name.length > (stages.get(match[1])?.length ?? 0)) stages.set(match[1], name);
    }
    for (const name of names) {
      if (!/^\.cw-owner-[1-9]\d*\.[a-f0-9]{32}$/.test(name)) continue;
      const owner = join(claims, name);
      const staged = stages.get(name.slice(".cw-owner-".length));
      const proof = staged ? decodeStageIdentities(staged.slice(staged.lastIndexOf(".") + 1)) : [];
      const verified = staged && (await optionalDirectory(join(claims, staged), proof.at(-1)));
      /** @type {Identity|undefined} */
      let observed;
      try {
        observed = await existingDirectory(owner);
        await beforeRead?.(owner, observed);
        await verifyDirectory(owner, observed);
        for (const entry of await directoryNames(owner, 7))
          if (entry.startsWith(INITIAL_INTENT_STAGE)) paths.push(join(owner, entry));
        await verifyDirectory(owner, observed);
      } catch (error) {
        if (errCode(error) !== "ENOENT") throw error;
        if (proof.length < 3 || (observed && (!verified || !sameIdentity(proof[1], observed))))
          throw cacheError("storage", "published or unverified claim disappeared during intent discovery", error);
        await verifyDirectory(claims, identity);
        await sync();
        await verifyDirectory(claims, identity);
        if (await optionalDirectory(owner)) throw cacheError("storage", "claim owner changed during discovery");
        disappeared = true;
        break;
      }
    }
    await verifyDirectory(claims, identity);
    if (!disappeared) return paths;
  }
  throw cacheError("storage", "claim owners changed repeatedly during intent discovery");
}

export const REPLACEMENT_PHASES = [
  "replacement-active",
  "replacement-retiring",
  ".cw-replacement-cleanup.applied",
  ".cw-replacement-cleanup.unapplied",
  ".cw-replacement-cleanup.done",
];
/** @param {string} unit @param {Identity} identity @param {string[]} entries */
export async function readReplacementPhases(unit, identity, entries) {
  const known = new Map();
  const published = new Set();
  const done = REPLACEMENT_PHASES[4];
  for (const phase of REPLACEMENT_PHASES) {
    const prefix = `.cw-phase.${phase}.`;
    const proofs = entries.filter((entry) => entry.startsWith(prefix));
    if (proofs.length > 1 || entries.includes(phase) || entries.includes(`.cw-begin.${phase}`))
      throw cacheError("storage", "unbound or contradictory replacement phase");
    if (!proofs.length) continue;
    const [proof] = proofs;
    const original = decodeStageIdentities(proof.slice(prefix.length));
    if (original.length !== 1) throw cacheError("storage", "invalid replacement phase identity");
    const path = join(unit, proof);
    await verifyDirectory(path, original[0]);
    await directoryNames(path, 0);
    await verifyDirectory(path, original[0]);
    known.set(proof, original[0]);
    published.add(phase);
  }
  const [active, retiring, applied, unapplied] = REPLACEMENT_PHASES;
  const phase = REPLACEMENT_PHASES.findLast((name) => published.has(name)) ?? "";
  if (published.has(applied) && published.has(unapplied))
    throw cacheError("storage", "contradictory replacement phases");
  if (
    phase !== done &&
    ((phase && !published.has(active)) ||
      ((published.has(applied) || published.has(unapplied)) && !published.has(retiring)))
  )
    throw cacheError("storage", "incomplete replacement phase history");
  await verifyDirectory(unit, identity);
  return { phase, known };
}

/** Snapshot once, or verify survivors against the independent retirement checkpoint.
 * @param {string} path @param {Identity} identity @param {string} ownerMarker @param {Identity[]} [expected]
 */
export async function readRetirementMarkers(path, identity, ownerMarker, expected) {
  const roles = [ownerMarker, ".cw-released", ".cw-next", ".cw-finalizing"];
  await verifyDirectory(path, identity);
  const names = await directoryNames(path, roles.length);
  if (names.some((name) => !roles.includes(name))) throw cacheError("storage", "unknown claim retirement evidence");
  /** @type {Map<string, Identity>} */
  const markers = new Map();
  const identities = Array.from({ length: 7 }, () => ({ dev: "0", ino: "0" }));
  const capture = async (/** @type {string} */ entry, /** @type {number} */ index) => {
    const observed = await existingDirectory(entry, expected?.[index]);
    markers.set(entry, observed);
    identities[index] = observed;
    return observed;
  };
  for (const [index, role] of roles.entries()) {
    if (!names.includes(role)) continue;
    const entry = join(path, role);
    if (role === ".cw-finalizing") {
      try {
        const pin = await existingDirectory(entry, expected?.[index]);
        await directoryNames(entry, 0);
        await verifyDirectory(entry, pin);
        markers.set(entry, pin);
        identities[index] = pin;
      } catch (error) {
        if (errCode(error) !== "ENOENT") throw error;
      }
      continue;
    }
    const observed = await capture(entry, index);
    const children = await directoryNames(entry, role === ".cw-next" ? 1 : 0);
    await verifyDirectory(entry, observed);
    if (!children.length) continue;
    if (children[0] !== "claim") throw cacheError("storage", "unknown claim successor entry");
    const ref = join(entry, "claim");
    await capture(ref, 4);
    const seen = new Set();
    for (const marker of await directoryNames(ref, 2)) {
      const match = /^\.cw-(from|ref)-[1-9]\d*\.[a-f0-9]{32}\.[0-9]{1,40}\.[0-9]{1,40}$/.exec(marker);
      if (match?.[0] !== marker || seen.has(match[1])) throw cacheError("storage", "invalid claim successor marker");
      seen.add(match[1]);
      const child = join(ref, marker);
      await capture(child, match[1] === "from" ? 5 : 6);
      await directoryNames(child, 0);
    }
  }
  await verifyDirectory(path, identity);
  return { markers, identities };
}

/** @param {string} claimPath @param {Identity} expected @param {()=>Promise<void>|void} [beforeReadRelease] */
export async function readOwner(claimPath, expected, beforeReadRelease) {
  await verifyDirectory(claimPath, expected);
  const entries = await directoryNames(claimPath, 5);
  const owners = entries.filter((name) => /^\.cw-owner-(\d+)\.([a-f0-9]{32})$/.test(name));
  if (
    owners.length !== 1 ||
    entries.some(
      (name) =>
        ![owners[0], ".cw-next", ".cw-released", ".cw-finalizing"].includes(name) &&
        !name.startsWith(INITIAL_INTENT_STAGE),
    )
  )
    throw cacheError("storage", "malformed transaction claim");
  const match = /^\.cw-owner-(\d+)\.([a-f0-9]{32})$/.exec(owners[0]);
  const pid = Number(match?.[1]);
  if (!Number.isSafeInteger(pid) || pid < 1) throw cacheError("storage", "invalid transaction PID");
  await existingDirectory(join(claimPath, owners[0]));
  await beforeReadRelease?.();
  let releaseIdentity = null;
  try {
    const proofPath = join(claimPath, ".cw-released");
    const proof = await existingDirectory(proofPath);
    if ((await directoryNames(proofPath, 1)).length) throw cacheError("storage", "nonempty transaction release proof");
    await verifyDirectory(proofPath, proof);
    releaseIdentity = proof;
  } catch (error) {
    if (errCode(error) !== "ENOENT") throw error;
  }
  await verifyDirectory(claimPath, expected);
  return { pid, token: /** @type {string} */ (match?.[2]), identity: expected, releaseIdentity };
}
/** @param {string} path @param {{pid:number,token:string,identity:Identity}} expected @param {()=>Promise<void>|void} [beforeReadRelease] */
export async function verifyClaim(path, expected, beforeReadRelease) {
  const owner = await readOwner(path, expected.identity, beforeReadRelease);
  if (owner.pid !== expected.pid || owner.token !== expected.token)
    throw cacheError("storage", "transaction claim owner changed");
  return owner;
}
/** @param {unknown} reason @param {string} message @param {unknown} [cause] */
export function cacheError(reason, message, cause) {
  const error = new Error(message, cause === undefined ? undefined : { cause });
  return /** @type {CacheError} */ (Object.assign(error, { code: "BOARD_ART_CACHE_UNAVAILABLE", reason }));
}

/** @param {unknown} error @param {string} message */
export function storageError(error, message) {
  return errCode(error) === "BOARD_ART_CACHE_UNAVAILABLE" ? error : cacheError("storage", message, error);
}

/** Resolve the stable private cache location without touching the filesystem. @param {unknown} origin @param {NodeJS.ProcessEnv} [env] @returns {BoardArtRoot|null} */
export function boardArtRoot(origin, env = process.env) {
  const canonicalOrigin = parseArtOrigin(origin);
  if (!canonicalOrigin) return null;
  const xdg = env.XDG_CACHE_HOME;
  const home = env.HOME || homedir();
  const base = xdg && isAbsolute(xdg) ? xdg : join(home, process.platform === "darwin" ? "Library/Caches" : ".cache");
  if (!isAbsolute(base)) throw cacheError("invalid-input", "no absolute user cache directory is available");
  const key = sha256(Buffer.from(canonicalOrigin, "utf8"));
  return { canonicalOrigin, path: join(base, "cw-cockpit", "board-art", key) };
}

/** @param {import('./board-art-cache-claims.mjs').ClaimOwner} owner */
export function claimFields(owner) {
  return `${owner.pid}.${owner.token}.${owner.identity.dev}.${owner.identity.ino}`;
}

/** @param {string} slot @param {string} claimsRoot @param {import('./board-art-cache-claims.mjs').ClaimOwner|null} predecessor */
export async function readSuccessor(slot, claimsRoot, predecessor) {
  const reference = join(slot, "claim");
  const slotEntries = await directoryNames(slot, 1);
  if (!slotEntries.length) return null;
  if (slotEntries[0] !== "claim") throw cacheError("storage", "unexpected successor slot entry");
  const identityAtStart = await existingDirectory(reference);
  const entries = await directoryNames(reference, 2);
  const entry = entries.find((name) => name.startsWith(".cw-ref-"));
  const from = predecessor && `.cw-from-${claimFields(predecessor)}`;
  if (!entry || entries.length !== (from ? 2 : 1) || (from && !entries.includes(from)))
    throw cacheError("storage", "malformed successor reference");
  for (const marker of entries) await existingDirectory(join(reference, marker));
  const match = /^\.cw-ref-(\d+)\.([a-f0-9]{32})\.([0-9]{1,40})\.([0-9]{1,40})$/.exec(entry);
  if (match?.[0] !== entry) throw cacheError("storage", "malformed successor identity");
  const pid = Number(match[1]);
  if (!Number.isSafeInteger(pid) || pid < 1) throw cacheError("storage", "invalid successor PID");
  const identity = { dev: match[3], ino: match[4] };
  const path = join(claimsRoot, `.cw-owner-${pid}.${match[2]}`);
  const claim = await readOwner(path, identity);
  if (claim.pid !== pid || claim.token !== match[2]) throw cacheError("storage", "successor reference mismatch");
  await verifyDirectory(reference, identityAtStart);
  if (predecessor) await verifyClaim(predecessor.path, predecessor);
  return { ...claim, path };
}

const EVIDENCE_ID =
  /^([1-9]\d*)\.([a-f0-9]{32})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})$/;
/** @param {string} value */
export function parseEvidenceId(value) {
  const match = EVIDENCE_ID.exec(value);
  const pid = Number(match?.[1]);
  if (match?.[0] !== value || !Number.isSafeInteger(pid)) return null;
  return {
    owner: { pid, token: match[2], identity: { dev: match[3], ino: match[4] } },
    identity: { dev: match[5], ino: match[6] },
  };
}

export const INTENT = /^\.cw-intent-(\d{3})-([A-Za-z0-9_-]{1,150})$/;
export const BINDING = /^\.cw-binding-(0|[1-9]\d{0,39})-(0|[1-9]\d{0,39})$/;
