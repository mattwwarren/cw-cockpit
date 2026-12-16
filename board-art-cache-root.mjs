import { execFile } from "node:child_process";
import { lstat, mkdir, opendir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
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
  const recordPath = join(path, entries[0]);
  await verifyDirectory(recordPath, identityOf(await lstat(recordPath, { bigint: true })));
  await verifyDirectory(path, identity);
  return {
    sequence,
    entry: entries[0],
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

const runPython = promisify(execFile);
// Node's rename has no exclusive variant. Use cockpit's existing Python runtime
// to call the native no-replace operation on names relative to a verified dirfd.
const EXCLUSIVE_RENAME = `
import ctypes, os, stat, sys
directory, source, dest, dev, ino, source_dev, source_ino = sys.argv[1:]
fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
def verify(info, dev, ino):
    if (info.st_dev, info.st_ino, info.st_uid, stat.S_IMODE(info.st_mode)) != (
        int(dev), int(ino), os.geteuid(), 0o700
    ) or not stat.S_ISDIR(info.st_mode):
        raise RuntimeError("cache directory identity changed")
verify(os.fstat(fd), dev, ino)
verify(os.stat(source, dir_fd=fd, follow_symlinks=False), source_dev, source_ino)
libc = ctypes.CDLL(None, use_errno=True)
if sys.platform == "linux":
    move, flags = libc.renameat2, 1  # RENAME_NOREPLACE
elif sys.platform == "darwin":
    move, flags = libc.renameatx_np, 4  # RENAME_EXCL
else:
    raise RuntimeError("exclusive cache rename is unavailable")
move.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
move.restype = ctypes.c_int
if move(fd, os.fsencode(source), fd, os.fsencode(dest), flags) != 0:
    error = ctypes.get_errno()
    raise OSError(error, os.strerror(error))
`;

/** @param {string} from @param {string} to @param {Identity} parent @param {Identity} identity */
export async function moveReplacementDirectory(from, to, parent, identity) {
  const directory = dirname(from);
  if (dirname(to) !== directory) throw cacheError("storage", "replacement evidence move crosses directories");
  try {
    await runPython(
      "python3",
      [
        "-I",
        "-S",
        "-c",
        EXCLUSIVE_RENAME,
        directory,
        basename(from),
        basename(to),
        parent.dev,
        parent.ino,
        identity.dev,
        identity.ino,
      ],
      { maxBuffer: 4096 },
    );
  } catch (error) {
    throw cacheError("storage", "exclusive replacement evidence move failed", error);
  }
  await verifyDirectory(directory, parent);
  await verifyDirectory(to, identity);
}

/** Make an empty proof directory whose final name carries its creation identity.
 * @param {string} parent @param {Identity} identity @param {string} prefix @param {string} [suffix]
 */
export async function createIdentityMarker(parent, identity, prefix, suffix = "") {
  const building = join(parent, ".cw-marker-building");
  await verifyDirectory(parent, identity);
  await mkdir(building, { mode: 0o700 });
  const marker = await existingDirectory(building);
  await moveVerifiedDirectory(
    building,
    join(parent, prefix + encodeStageIdentities([marker]) + suffix),
    new Map([
      [parent, identity],
      [building, marker],
    ]),
  );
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
  if (!bytes.length || bytes.length > 112 || bytes.length % 16 !== 0 || bytes.toString("base64url") !== encoded)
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

/** @param {string} claims */
export async function initialIntentStages(claims) {
  const identity = await existingDirectory(claims);
  const paths = [];
  for (const name of await directoryNames(claims, 4096)) {
    if (!/^\.cw-(?:owner|retired)-/.test(name)) continue;
    const owner = join(claims, name);
    const ownerIdentity = await existingDirectory(owner);
    for (const entry of await directoryNames(owner, 7))
      if (entry.startsWith(INITIAL_INTENT_STAGE)) paths.push(join(owner, entry));
    await verifyDirectory(owner, ownerIdentity);
  }
  await verifyDirectory(claims, identity);
  return paths;
}

/** Snapshot once before compaction or check the surviving entries against that snapshot.
 * @param {string} path @param {Identity} identity @param {string} ownerMarker @param {boolean} snapshot
 */
export async function readRetirementMarkers(path, identity, ownerMarker, snapshot) {
  const roles = [ownerMarker, ".cw-released", ".cw-next", ".cw-finalizing"];
  await verifyDirectory(path, identity);
  const names = await directoryNames(path, roles.length + 1);
  const proofs = names.filter((name) => name.startsWith(RETIRED_CLAIM_PROOF));
  if (proofs.length > 1 || names.some((name) => !roles.includes(name) && !proofs.includes(name)))
    throw cacheError("storage", "unknown claim retirement evidence");
  const proof = proofs[0] && join(path, proofs[0]);
  const expected = proof ? decodeStageIdentities(proofs[0].slice(RETIRED_CLAIM_PROOF.length)) : null;
  if ((expected && expected.length !== 7) || (!proof && !snapshot && names.length))
    throw cacheError("storage", "claim retirement has no exact identity checkpoint");
  /** @type {Map<string, Identity>} */
  const markers = new Map();
  const absent = { dev: "0", ino: "0" };
  const identities = Array.from({ length: 7 }, () => absent);
  if (proof) {
    markers.set(proof, await existingDirectory(proof));
    if ((await directoryNames(proof, 1)).length) throw cacheError("storage", "nonempty claim retirement checkpoint");
  }
  const capture = async (/** @type {string} */ entry, /** @type {number} */ index) => {
    const original = expected?.[index];
    const observed = await optionalDirectory(entry, original);
    if (observed) {
      markers.set(entry, original ?? observed);
      identities[index] = observed;
    }
    return observed;
  };
  for (const [index, role] of roles.entries()) {
    if (!names.includes(role)) continue;
    const entry = join(path, role);
    if (!(await capture(entry, index)) || role !== ".cw-next") continue;
    await verifyDirectory(entry, identities[index]);
    const children = await directoryNames(entry, 1);
    if (!children.length) continue;
    if (children[0] !== "claim") throw cacheError("storage", "unknown claim successor entry");
    const ref = join(entry, "claim");
    if (!(await capture(ref, 4))) throw cacheError("storage", "claim successor disappeared");
    const seen = new Set();
    for (const marker of await directoryNames(ref, 2)) {
      const match = /^\.cw-(from|ref)-[1-9]\d*\.[a-f0-9]{32}\.[0-9]{1,40}\.[0-9]{1,40}$/.exec(marker);
      if (match?.[0] !== marker || seen.has(match[1])) throw cacheError("storage", "invalid claim successor marker");
      seen.add(match[1]);
      if (!(await capture(join(ref, marker), match[1] === "from" ? 5 : 6)))
        throw cacheError("storage", "claim successor marker disappeared");
    }
  }
  await verifyDirectory(path, identity);
  return { markers, proof, identities };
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
        !name.startsWith(INITIAL_INTENT_STAGE) &&
        !name.startsWith(RETIRED_CLAIM_PROOF),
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
