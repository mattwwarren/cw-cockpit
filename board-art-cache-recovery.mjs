import { mkdir, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  confirmRelease,
  existingDirectory,
  pidDead,
  retiredOwnerPath,
  verifyClaim,
  verifyDirectory,
} from "./board-art-cache-claims.mjs";
import {
  cacheBoundary,
  cacheError,
  directoryNames,
  openCacheParent,
  readCacheFile,
  removeCacheFile,
  sameIdentity,
  storageError,
  syncCacheDirectory,
  syncParent,
  verifyParentHandle,
} from "./board-art-cache-fs.mjs";
import {
  cleanupEvidence,
  discardUnpublishedIntents,
  discoverEvidence,
  finishCleanup,
  parseEvidenceId,
  readBinding,
  readIntent,
  readMarkers,
  retireIntent,
  verifyMarkers,
} from "./board-art-cache-intent.mjs";
import {
  matchesReplacementState,
  validateReplacementIntent,
  verifyReplacementOutcome,
} from "./board-art-cache-replace.mjs";
import {
  decodeStageIdentities,
  encodeStageIdentities,
  INITIAL_INTENT_STAGE,
  initialIntentStages,
  moveVerifiedDirectory,
  optionalDirectory,
  RETIRED_CLAIM_PROOF,
  readRetirementMarkers,
  verifyDirectoryChain,
} from "./board-art-cache-root.mjs";
import { MAX_PACK_BYTES, sha256 } from "./board-art-contract.mjs";
import { errCode } from "./errors.mjs";

/** @param {any} tx @param {import('./board-art-cache-intent.mjs').Owner} owner */
async function authenticate(tx, owner) {
  const sameClaim = (/** @type {any} */ claim) =>
    claim.pid === owner.pid && claim.token === owner.token && sameIdentity(claim.identity, owner.identity);
  if (sameClaim(tx.claim)) {
    await verifyClaim(tx.claim.path, owner);
    return;
  }
  const predecessor = tx.claim.lineage.find(sameClaim);
  if (predecessor && (await confirmRelease(predecessor))) return;
  // An anchor can advance before compaction discovers reappeared evidence.
  // Its predecessor remains addressable by the exact retained release.
  const claimsRoot = dirname(tx.claim.path);
  const claimsIdentity = await existingDirectory(claimsRoot);
  await syncCacheDirectory(claimsRoot, claimsIdentity);
  const retained = { ...owner, path: join(claimsRoot, `.cw-owner-${owner.pid}.${owner.token}`) };
  for (const path of [retained.path, retiredOwnerPath(claimsRoot, retained)]) {
    try {
      if (await confirmRelease({ ...retained, path })) {
        await verifyDirectory(claimsRoot, claimsIdentity);
        return;
      }
    } catch (error) {
      if (errCode(error) !== "ENOENT") throw error;
    }
  }
  throw cacheError("storage", "replacement claim has no exact durable release");
}

/** @param {any} tx */
async function discardInitialIntents(tx) {
  const origin = tx.origin;
  const claims = join(origin.path, ".cw-claims");
  await verifyParentHandle(origin);
  for (const stage of await initialIntentStages(claims)) {
    const proof = parseEvidenceId(basename(stage).slice(INITIAL_INTENT_STAGE.length + 1));
    if (!proof) throw cacheError("storage", "unproved initial replacement intent");
    const { owner, identity } = proof;
    const claim = dirname(stage);
    const path = join(claims, `.cw-owner-${owner.pid}.${owner.token}`);
    if (claim !== path && claim !== retiredOwnerPath(claims, { ...owner, path }))
      throw cacheError("storage", "initial replacement intent claim changed");
    await authenticate(tx, owner);
    await verifyParentHandle(origin);
    await verifyDirectory(claim, owner.identity);
    await verifyDirectory(stage, identity);
    if ((await directoryNames(stage, 1)).length) throw cacheError("storage", "initial replacement intent is nonempty");
    await verifyDirectory(claim, owner.identity);
    await verifyDirectory(stage, identity);
    await rmdir(stage);
    await syncCacheDirectory(claim, owner.identity);
  }
}

/** Reconcile one interrupted replacement before callback admission. @param {any} tx */
export async function reconcileBoardArt(tx) {
  const origin = tx.origin;
  try {
    await discardInitialIntents(tx);
    await discardUnpublishedIntents(origin, (owner) => authenticate(tx, owner));
    const location = await discoverEvidence(origin);
    if (!location) return;
    const cleanup = cleanupEvidence(location);
    const unit = join(origin.path, location);
    const identity = cleanup?.identity ?? (await existingDirectory(unit));
    if (cleanup) {
      await authenticate(tx, cleanup.owner);
      await finishCleanup(origin, location, identity, async (original) => {
        const intent = await readIntent(unit, original);
        const owner = validateReplacementIntent(intent, origin.identity, identity);
        if (
          owner.pid !== cleanup.owner.pid ||
          owner.token !== cleanup.owner.token ||
          !sameIdentity(owner.identity, cleanup.owner.identity)
        )
          throw cacheError("storage", "replacement cleanup owner changed");
        const { parent, name } = await openIntentParent(tx, intent.target);
        try {
          const binding = readBinding(original);
          if (cleanup.mode === "applied" && !binding) throw cacheError("storage", "applied replacement lacks binding");
          const settled = cleanup.mode === "applied" ? replacementState(binding, intent.next) : intent.old;
          await verifyReplacementOutcome(
            parent,
            intent.parentIdentity,
            name,
            settled,
            intent.scratch,
            intent.next.bytes,
          );
        } finally {
          await parent.close();
        }
      });
      return;
    }
    const markers = await readMarkers(unit, identity);
    const intent = await readIntent(unit, markers);
    const owner = validateReplacementIntent(intent, origin.identity, identity);
    await authenticate(tx, owner);
    await syncCacheDirectory(unit, identity);
    const binding = readBinding(markers);
    const { parent, name } = await openIntentParent(tx, intent.target);
    try {
      if (!sameIdentity(parent.identity, intent.parentIdentity))
        throw cacheError("storage", "replacement parent changed");
      const target = await readCacheFile(parent, name, MAX_PACK_BYTES);
      const scratch = await readCacheFile(parent, intent.scratch, intent.next.bytes);
      const newState = replacementState(binding, intent.next);
      const applied = binding && matchesReplacementState(newState, target);
      const settled = applied ? newState : intent.old;
      if (!matchesReplacementState(settled, target))
        throw cacheError("storage", "replacement target state is ambiguous");
      if (
        scratch.status === "present" &&
        (applied ||
          location === "replacement-retiring" ||
          !sameIdentity(scratch.identity, binding) ||
          (scratch.bytes.length === intent.next.bytes && sha256(scratch.bytes) !== intent.next.sha256))
      )
        throw cacheError("storage", "unbound or invalid replacement scratch");
      if (!applied && binding && location === "replacement-active") {
        const checkEvidence = () => verifyMarkers(unit, identity, markers);
        await checkEvidence();
        await removeCacheFile(
          parent,
          intent.scratch,
          {
            parentIdentity: intent.parentIdentity,
            identity: binding,
            content:
              scratch.status === "present" ? { bytes: scratch.bytes.length, sha256: sha256(scratch.bytes) } : undefined,
          },
          false,
          checkEvidence,
        );
      }
      await syncParent(parent, "replacement-target");
      const verifyOutcome = () =>
        verifyReplacementOutcome(parent, intent.parentIdentity, name, settled, intent.scratch, intent.next.bytes);
      await verifyOutcome();
      await retireIntent(origin, location, identity, owner, markers, !!applied, verifyOutcome);
    } finally {
      await parent.close();
    }
  } catch (error) {
    throw storageError(error, "replacement reconciliation failed");
  }
}

/** @param {Identity|null} identity @param {{bytes:number, sha256:string}} digest */
const replacementState = (identity, { bytes, sha256 }) => ({ status: "present", identity, bytes, sha256 });

/** @param {any} tx @param {string} target */
async function openIntentParent(tx, target) {
  const parent = await openCacheParent(tx.root, dirname(target) === "." ? "" : dirname(target), {
    tx,
    hooks: tx.testHooks,
  });
  if ("status" in parent) throw cacheError("storage", "replacement parent is missing");
  return { parent, name: basename(target) };
}

/** @typedef {import('./board-art-cache-fs.mjs').Identity} Identity */
/** @typedef {import('./board-art-cache-fs.mjs').Hooks} Hooks */

/** @param {string} claimsRoot @param {string} retired @param {()=>Promise<void>} requireNoEvidence @param {Hooks} [hooks] */
export async function finishRetiredOwner(claimsRoot, retired, requireNoEvidence, hooks) {
  const name = retired.slice(retired.lastIndexOf("/") + 1);
  const match = /^\.cw-retired-([1-9]\d*)\.([a-f0-9]{32})\.([0-9]{1,40})\.([0-9]{1,40})$/.exec(name);
  const pid = Number(match?.[1]);
  if (match?.[0] !== name || !Number.isSafeInteger(pid)) throw cacheError("storage", "malformed retired claim name");
  const identity = { dev: match[3], ino: match[4] };
  const claimsIdentity = await existingDirectory(claimsRoot);
  await syncCacheDirectory(claimsRoot, claimsIdentity);
  await syncCacheDirectory(retired, identity);
  const known = new Map([
    [claimsRoot, claimsIdentity],
    [retired, identity],
  ]);
  const ownerMarker = `.cw-owner-${pid}.${match[2]}`;
  const { markers, proof } = await readRetirementMarkers(retired, identity, ownerMarker, false);
  if (markers.has(join(retired, ".cw-finalizing")) && !pidDead(pid)) return;
  for (const [path, marker] of markers) known.set(path, marker);
  await removeDirectories(known, undefined, async (path, markerIdentity) => {
    if (path === join(retired, ".cw-released")) {
      await cacheBoundary(hooks, "release-retirement", "before-remove", path, markerIdentity);
      await requireNoEvidence();
      await verifyDirectory(
        join(retired, ownerMarker),
        /** @type {Identity} */ (known.get(join(retired, ownerMarker))),
      );
    }
    if (path === proof) {
      await syncCacheDirectory(retired, identity);
      if ((await directoryNames(retired, 1))[0] !== basename(proof))
        throw cacheError("storage", "claim retirement evidence changed");
    }
    const checkpointIdentity = proof && markers.get(proof);
    if (checkpointIdentity && path !== retired) await verifyDirectory(proof, checkpointIdentity);
  });
}

/** @param {Map<string,Identity>} known @param {Hooks} [hooks] @param {(path:string,identity:Identity)=>Promise<void>} [beforeRemove] */
async function removeDirectories(known, hooks, beforeRemove) {
  for (const [path, identity] of [...known].reverse()) {
    const parent = dirname(path);
    const parentIdentity = known.get(parent);
    if (!parentIdentity) break;
    await cacheBoundary(hooks, "claim-stage-retirement", "before-remove", path, identity);
    await beforeRemove?.(path, identity);
    await verifyDirectoryChain(path, known);
    await rmdir(path);
    await syncCacheDirectory(parent, parentIdentity);
  }
}

/** Under the acquired successor, reclaim only exact stages whose process is gone.
 * @param {string} claimsRoot @param {string[]} names @param {Hooks} [hooks]
 */
export async function discardDeadClaimStages(claimsRoot, names, hooks) {
  const claimsIdentity = await existingDirectory(claimsRoot);
  for (const stageName of names) {
    const match = /^\.cw-stage-(building-)?([1-9]\d*)\.([a-f0-9]{32})(?:\.([A-Za-z0-9_-]{22,150}))?$/.exec(stageName);
    if (match?.[0] !== stageName) continue;
    const [, building, rawPid, token, encoded] = match;
    const pid = Number(rawPid);
    if (!Number.isSafeInteger(pid)) throw cacheError("storage", "invalid staged claim PID");
    if (!pidDead(pid)) continue;
    if (!encoded) throw cacheError("storage", "dead claim stage has no identity checkpoint");
    const proof = decodeStageIdentities(encoded);
    if (building ? proof.length > 6 : proof.length < 6) throw cacheError("storage", "invalid claim stage checkpoint");
    const [identity, ownerIdentity, markerIdentity, slotIdentity, refIdentity, refMarker, fromMarker] = proof;
    const stage = join(claimsRoot, stageName);
    if (!(await optionalDirectory(stage, identity))) continue;
    const known = new Map([
      [claimsRoot, claimsIdentity],
      [stage, identity],
    ]);
    await verifyDirectoryChain(stage, known);
    await syncCacheDirectory(claimsRoot, claimsIdentity);
    await syncCacheDirectory(stage, identity);
    const namespace = `.cw-owner-${pid}.${token}`;
    const owner = { path: join(claimsRoot, namespace), pid, token, identity: ownerIdentity };
    const exact = ownerIdentity && `.cw-ref-${pid}.${token}.${ownerIdentity.dev}.${ownerIdentity.ino}`;
    const ownerMarkers = new Map([
      [namespace, markerIdentity],
      [".cw-next", slotIdentity],
    ]);
    for (const entry of await directoryNames(stage, 2)) {
      if (entry !== namespace && entry !== ".cw-ref") throw cacheError("storage", "unexpected claim staging entry");
      const directory = join(stage, entry);
      const expected = entry === namespace ? ownerIdentity : refIdentity;
      if (!expected) throw cacheError("storage", "unproved claim staging entry");
      await verifyDirectory(directory, expected);
      known.set(directory, expected);
      for (const marker of await directoryNames(directory, 2)) {
        const from = /^\.cw-from-[1-9]\d*\.[a-f0-9]{32}\.[0-9]{1,40}\.[0-9]{1,40}$/.exec(marker)?.[0] === marker;
        const refProof = from ? fromMarker : marker === exact ? refMarker : undefined;
        const markerProof = entry === namespace ? ownerMarkers.get(marker) : refProof;
        if (!markerProof) throw cacheError("storage", "unexpected claim staging marker");
        const path = join(directory, marker);
        await verifyDirectory(path, markerProof);
        if ((await directoryNames(path, 1)).length) throw cacheError("storage", "nonempty claim staging marker");
        known.set(path, markerProof);
      }
    }
    const ref = join(stage, ".cw-ref");
    if (!building && known.has(ref)) await retireUnpublishedOwner(claimsRoot, owner, ownerMarkers, known, hooks);
    await removeDirectories(known, hooks);
    await cacheBoundary(hooks, "claim-stage-retirement", "after-parent-sync", claimsRoot, claimsIdentity);
    await verifyDirectory(claimsRoot, claimsIdentity);
  }
}

/** @param {string} claimsRoot @param {import('./board-art-cache-claims.mjs').ClaimOwner} owner
 * @param {Map<string,Identity>} markers @param {Map<string,Identity>} stage @param {Hooks} [hooks]
 */
async function retireUnpublishedOwner(claimsRoot, owner, markers, stage, hooks) {
  const { path, identity } = owner;
  const claimsIdentity = /** @type {Identity} */ (stage.get(claimsRoot));
  const retired = retiredOwnerPath(claimsRoot, owner);
  const location = (await optionalDirectory(path, identity)) ? path : retired;
  await syncCacheDirectory(claimsRoot, claimsIdentity);
  if (!(await optionalDirectory(location, identity))) return;
  const known = new Map([
    [claimsRoot, claimsIdentity],
    [location, identity],
  ]);
  for (const entry of await directoryNames(location, 2)) {
    const proof = markers.get(entry);
    if (!proof) throw cacheError("storage", "unexpected unpublished owner marker");
    const marker = join(location, entry);
    await verifyDirectory(marker, proof);
    if ((await directoryNames(marker, 1)).length) throw cacheError("storage", "ambiguous unpublished claim");
    known.set(marker, proof);
  }
  // The sealed stage keeps the original identities throughout in-place
  // removal. Its reference could not be published while still in the stage.
  await cacheBoundary(hooks, "claim-stage-retirement", "before-owner-retirement", location, identity);
  const checkStage = async () => {
    for (const directory of stage.keys()) await verifyDirectoryChain(directory, stage);
  };
  await syncCacheDirectory(location, identity);
  await removeDirectories(known, hooks, checkStage);
}

/** @param {string} claimsRoot @param {string} path @param {import("./board-art-cache-claims.mjs").ClaimOwner} owner */
export async function retireOwner(claimsRoot, path, owner) {
  const retired = retiredOwnerPath(claimsRoot, owner);
  const claimsIdentity = await existingDirectory(claimsRoot);
  const { releaseIdentity } = await verifyClaim(path, owner);
  const ownerMarker = `.cw-owner-${owner.pid}.${owner.token}`;
  const checkpoint = await readRetirementMarkers(path, owner.identity, ownerMarker, true);
  const release = join(path, ".cw-released");
  if (!sameIdentity(checkpoint.markers.get(release), releaseIdentity))
    throw cacheError("storage", "claim release changed before compaction");
  const proof = checkpoint.proof || join(path, RETIRED_CLAIM_PROOF + encodeStageIdentities(checkpoint.identities));
  if (!checkpoint.proof) await mkdir(proof, { mode: 0o700 });
  const proofIdentity = checkpoint.markers.get(proof) ?? (await existingDirectory(proof));
  await syncCacheDirectory(path, owner.identity);
  const confirmed = await readRetirementMarkers(path, owner.identity, ownerMarker, false);
  if (
    !sameIdentity(confirmed.markers.get(proof), proofIdentity) ||
    !sameIdentity(confirmed.markers.get(release), releaseIdentity)
  )
    throw cacheError("storage", "claim retirement evidence changed during checkpoint sync");
  await moveVerifiedDirectory(
    path,
    retired,
    new Map([
      [claimsRoot, claimsIdentity],
      [path, owner.identity],
    ]),
  );
  await syncCacheDirectory(claimsRoot, claimsIdentity);
  return retired;
}
