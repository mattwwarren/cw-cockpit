import { rmdir } from "node:fs/promises";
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
  readCacheFile,
  removeCacheFile,
  sameIdentity,
  storageError,
  syncCacheDirectory,
  syncParent,
  verifyParentHandle,
} from "./board-art-cache-fs.mjs";
import {
  discardUnpublishedIntent,
  discoverEvidence,
  findInitialIntents,
  finishCleanup,
  readMarkers,
  retireIntent,
  verifyMarkers,
} from "./board-art-cache-intent.mjs";
import {
  matchesReplacementState,
  openIntentParent,
  readBinding,
  readIntent,
  replacementState,
  verifyIntentOwner,
  verifyReplacementOutcome,
} from "./board-art-cache-replace.mjs";
import {
  decodeStageIdentities,
  INITIAL_INTENT_STAGE,
  optionalDirectory,
  parseEvidenceId,
  RETIRED_CLAIM_PROOF,
  RETIRED_CLAIM_RECORD,
  RETIRED_CLAIM_START,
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
  for (const stage of await findInitialIntents(origin, tx.checkDeadline)) {
    const name = basename(stage);
    const claim = dirname(stage);
    const initial = name === INITIAL_INTENT_STAGE;
    const observed = await existingDirectory(claim);
    const fields = basename(claim).slice(".cw-owner-".length);
    const proof = parseEvidenceId(
      initial ? `${fields}.${observed.dev}.${observed.ino}.0.0` : name.slice(INITIAL_INTENT_STAGE.length + 1),
    );
    if (!proof || claim !== join(claims, `.cw-owner-${proof.owner.pid}.${proof.owner.token}`))
      throw cacheError("storage", "unproved initial replacement intent");
    const { owner } = proof;
    const identity = initial ? await existingDirectory(stage) : proof.identity;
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
    const evidence = await discoverEvidence(origin, tx.checkDeadline);
    if (!evidence) return;
    const { unit, owner, identity, phase } = evidence;
    await authenticate(tx, owner);
    if (!phase) {
      await discardUnpublishedIntent(origin, evidence);
      if (await discoverEvidence(origin, tx.checkDeadline))
        throw cacheError("storage", "unpublished replacement evidence remains");
      return;
    }
    const mode = phase.startsWith(".cw-replacement-cleanup.") && phase.slice(phase.lastIndexOf(".") + 1);
    if (mode) {
      await finishCleanup(origin, unit, phase, identity, async (original) => {
        const intent = await readIntent(unit, original);
        verifyIntentOwner(intent, origin.identity, evidence);
        const { parent, name } = await openIntentParent(tx, intent.target);
        try {
          const binding = readBinding(original);
          if (mode === "applied" && !binding) throw cacheError("storage", "applied replacement lacks binding");
          const settled = mode === "applied" ? replacementState(binding, intent.next) : intent.old;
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
    verifyIntentOwner(intent, origin.identity, evidence);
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
          phase === "replacement-retiring" ||
          !sameIdentity(scratch.identity, binding) ||
          (scratch.bytes.length === intent.next.bytes && sha256(scratch.bytes) !== intent.next.sha256))
      )
        throw cacheError("storage", "unbound or invalid replacement scratch");
      if (!applied && binding && phase === "replacement-active") {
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
      await retireIntent(origin, unit, phase, identity, markers, !!applied, verifyOutcome);
    } finally {
      await parent.close();
    }
  } catch (error) {
    throw storageError(error, "replacement reconciliation failed");
  }
}
/** @typedef {import('./board-art-cache-fs.mjs').Identity} Identity */
/** @typedef {import('./board-art-cache-fs.mjs').Hooks} Hooks */
/** @param {string} claimsRoot @param {string} proof @param {()=>Promise<void>} requireNoEvidence @param {Hooks} [hooks] */
export async function finishRetiredOwner(claimsRoot, proof, requireNoEvidence, hooks) {
  const match = /^([1-9]\d*)\.([a-f0-9]{32})\.([A-Za-z0-9_-]{192})$/.exec(
    basename(proof).slice(RETIRED_CLAIM_RECORD.length),
  );
  const pid = Number(match?.[1]);
  if (!match || !Number.isSafeInteger(pid)) throw cacheError("storage", "malformed claim retirement checkpoint");
  const [identity, checkpointIdentity, ...original] = decodeStageIdentities(match[3]);
  const ownerMarker = `.cw-owner-${pid}.${match[2]}`;
  const path = join(claimsRoot, ownerMarker);
  const checkpoint = join(claimsRoot, `${RETIRED_CLAIM_PROOF}${pid}.${match[2]}`);
  const record = await existingDirectory(proof);
  const parent = await existingDirectory(claimsRoot);
  const checkProof = async () => {
    await verifyDirectory(claimsRoot, parent);
    await verifyDirectory(proof, record);
    await directoryNames(proof, 0);
    await verifyDirectory(checkpoint, checkpointIdentity);
  };
  await syncCacheDirectory(claimsRoot, parent);
  if (await optionalDirectory(path, identity)) {
    await checkProof();
    await syncCacheDirectory(path, identity);
    const { markers } = await readRetirementMarkers(path, identity, ownerMarker, original);
    if (markers.has(join(path, ".cw-finalizing")) && !pidDead(pid)) return;
    const known = new Map([[claimsRoot, parent], [path, identity], ...markers]);
    await removeDirectories(known, hooks, async (entry, marker) => {
      if (entry === join(path, ".cw-released")) {
        await cacheBoundary(hooks, "release-retirement", "before-remove", entry, marker);
        await requireNoEvidence();
      }
      await checkProof();
    });
  }
  await syncCacheDirectory(claimsRoot, parent);
  if (await optionalDirectory(path)) throw cacheError("storage", "retired claim reappeared");
  if (await optionalDirectory(checkpoint, checkpointIdentity)) {
    await checkProof();
    await rmdir(checkpoint);
    await syncCacheDirectory(claimsRoot, parent);
  }
  const start = join(claimsRoot, `${RETIRED_CLAIM_START}${pid}.${match[2]}.${identity.dev}.${identity.ino}`);
  const begun = await optionalDirectory(start);
  if (begun) {
    await directoryNames(start, 0);
    await verifyDirectory(start, begun);
    await rmdir(start);
    await syncCacheDirectory(claimsRoot, parent);
  }
  await verifyDirectory(proof, record);
  await rmdir(proof);
  await syncCacheDirectory(claimsRoot, parent);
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
  /** @type {Map<string, Array<{name:string,building:boolean,proof:Identity[]}>>} */
  const stages = new Map();
  for (const name of names) {
    const match = /^\.cw-stage-(building-)?([1-9]\d*)\.([a-f0-9]{32})(?:\.([A-Za-z0-9_-]{22,150}))?$/.exec(name);
    if (match?.[0] !== name) continue;
    const [, building, rawPid, token, encoded] = match;
    const pid = Number(rawPid);
    if (!Number.isSafeInteger(pid) || (!building && !encoded)) throw cacheError("storage", "invalid staged claim");
    if (!pidDead(pid)) continue;
    const key = `${pid}.${token}`;
    const records = stages.get(key) ?? [];
    if (encoded) records.push({ name, building: !!building, proof: decodeStageIdentities(encoded) });
    stages.set(key, records);
  }
  for (const [key, records] of stages) {
    const paths = new Map([[claimsRoot, claimsIdentity]]);
    const checkpoints = new Map(paths);
    const latest = records.sort((a, b) => a.proof.length - b.proof.length).at(-1);
    const proof = latest?.proof ?? [];
    for (const [index, entry] of records.entries()) {
      const length = entry.proof.length;
      if (
        (entry.building ? length > 6 : length < 6) ||
        records[index - 1]?.proof.length === length ||
        !entry.proof.every((/** @type {Identity} */ identity, /** @type {number} */ step) =>
          sameIdentity(identity, proof[step]),
        )
      )
        throw cacheError("storage", "contradictory claim stage checkpoints");
      const path = join(claimsRoot, entry.name);
      const identity = await existingDirectory(path);
      await directoryNames(path, 0);
      checkpoints.set(path, identity);
    }
    const checkProofs = async () => {
      for (const directory of checkpoints.keys()) await verifyDirectoryChain(directory, checkpoints);
    };
    const stage = join(claimsRoot, `.cw-stage-building-${key}`);
    const identity = await optionalDirectory(stage, proof[0]);
    await syncCacheDirectory(claimsRoot, claimsIdentity);
    if (identity) {
      if (records.length !== proof.length) throw cacheError("storage", "claim stage checkpoint is missing");
      paths.set(stage, identity);
      await syncCacheDirectory(stage, identity);
      await discardStageEntries(key, stage, paths, proof, !!latest && !latest.building, checkProofs, hooks);
    } else if (await optionalDirectory(stage)) throw cacheError("storage", "claim stage reappeared");
    await removeDirectories(checkpoints, hooks);
    await cacheBoundary(hooks, "claim-stage-retirement", "after-parent-sync", claimsRoot, claimsIdentity);
    await verifyDirectory(claimsRoot, claimsIdentity);
  }
}
/** @param {string} key @param {string} stage @param {Map<string,Identity>} known
 * @param {Identity[]} proof @param {boolean} sealed @param {()=>Promise<void>} checkProofs @param {Hooks} [hooks] */
async function discardStageEntries(key, stage, known, proof, sealed, checkProofs, hooks) {
  const claimsRoot = dirname(stage);
  const [, ownerIdentity, markerIdentity, slotIdentity, refIdentity, refMarker, fromMarker] = proof;
  const namespace = `.cw-owner-${key}`;
  const path = join(claimsRoot, namespace);
  const ref = join(stage, ".cw-ref");
  const names = await directoryNames(stage, proof.length ? 1 : 0);
  if (names.length) {
    if (names[0] !== ".cw-ref" || (!refIdentity && proof.length !== 4))
      throw cacheError("storage", "unexpected claim staging entry");
    const observed = await existingDirectory(ref, refIdentity);
    known.set(ref, observed);
    const exact = ownerIdentity && `.cw-ref-${key}.${ownerIdentity.dev}.${ownerIdentity.ino}`;
    for (const marker of await directoryNames(ref, refIdentity ? 2 : 0)) {
      const from = /^\.cw-from-[1-9]\d*\.[a-f0-9]{32}\.[0-9]{1,40}\.[0-9]{1,40}$/.exec(marker)?.[0] === marker;
      const expected = from ? fromMarker : marker === exact ? refMarker : null;
      if (!expected && (sealed || ((marker !== exact || proof.length !== 5) && (!from || proof.length !== 6))))
        throw cacheError("storage", "unexpected claim reference marker");
      const child = join(ref, marker);
      const identity = await existingDirectory(child, expected ?? undefined);
      await directoryNames(child, 0);
      known.set(child, identity);
    }
  }
  if (proof.length && (!sealed || known.has(ref))) {
    const identity = await optionalDirectory(path, ownerIdentity);
    if (identity) {
      const [pid, token] = key.split(".");
      const owner = { path, pid: Number(pid), token, identity };
      const markers = new Map([
        [namespace, markerIdentity],
        [".cw-next", slotIdentity],
      ]);
      await retireUnpublishedOwner(owner, markers, known, proof.length, checkProofs, hooks);
    }
  }
  await removeDirectories(known, hooks, checkProofs);
}
/** @param {import('./board-art-cache-claims.mjs').ClaimOwner} owner
 * @param {Map<string,Identity>} markers @param {Map<string,Identity>} stage @param {number} step @param {()=>Promise<void>} checkProofs @param {Hooks} [hooks]
 */
async function retireUnpublishedOwner({ path, identity, pid, token }, markers, stage, step, checkProofs, hooks) {
  const claimsRoot = dirname(path);
  const claimsIdentity = /** @type {Identity} */ (stage.get(claimsRoot));
  const retired = retiredOwnerPath(claimsRoot, { path, identity, pid, token });
  if (await optionalDirectory(retired))
    throw cacheError("storage", "unpublished owner retirement destination is occupied");
  await syncCacheDirectory(claimsRoot, claimsIdentity);
  const known = new Map([
    [claimsRoot, claimsIdentity],
    [path, identity],
  ]);
  for (const entry of await directoryNames(path, step === 1 ? 0 : 2)) {
    const proof = markers.get(entry);
    if (!proof && entry !== (step === 2 ? basename(path) : step === 3 ? ".cw-next" : ""))
      throw cacheError("storage", "unexpected unpublished owner marker");
    const marker = join(path, entry);
    const observed = await existingDirectory(marker, proof);
    if ((await directoryNames(marker, 1)).length) throw cacheError("storage", "ambiguous unpublished claim");
    known.set(marker, observed);
  }
  await cacheBoundary(hooks, "claim-stage-retirement", "before-owner-retirement", path, identity);
  const checkStage = async () => {
    await checkProofs();
    if (await optionalDirectory(retired))
      throw cacheError("storage", "unpublished owner retirement destination is occupied");
    for (const directory of stage.keys()) await verifyDirectoryChain(directory, stage);
  };
  await syncCacheDirectory(path, identity);
  await removeDirectories(known, hooks, checkStage);
}
