# Board art cache primitives

These modules are internal filesystem building blocks. They do not fetch art,
apply generation policy, manage reader leases, enforce quota, or expose a public
store API.

## Root and verified parents

boardArtRoot(origin, env) parses the configured origin before selecting a
cache location. Disabled and invalid origins return null. A valid origin
returns exactly { canonicalOrigin, path }, where path is the SHA-256 of the
canonical UTF-8 origin below cw-cockpit/board-art in the absolute XDG cache
directory. An unset, empty, or relative XDG override selects macOS
Library/Caches or ~/.cache under an absolute home.

openBoardArtParent(root, relativeParent) is standalone and creates nothing.
It returns an opaque open parent handle, or { status: "missing" } after a
trusted ancestor has been synced and the missing path rechecked. Missing does
not carry a handle. The caller closes an open standalone handle. Transaction
parents are opened with openBoardArtParent(tx, relativeParent) and must already
exist. Acquisition creates the dedicated cache directories and confirms the
containing-directory syncs on retries, including for components already visible.
The wrapper closes transaction handles after admitted work drains.

Ordinary ancestors can belong to UID 0 or the effective UID and must deny
writes by group and other users. A root-owned
sticky temporary ancestor is accepted only when the path continues through a
private user-owned child. Cache-owned directories use mode 0700; new files
use 0600. Opens reject links and compare the path and opened descriptor
identity. Absence is useful only after syncing and rechecking the containing
directory.

Caller data paths use lowercase ASCII components matching
^[a-z0-9][a-z0-9._-]{0,254}$, without a trailing dot. Paths use literal
slashes, contain no empty components, and are not decoded or normalized.
Only parent arguments accept the empty string, meaning the origin root.
Single names contain exactly one component. replacement-* and .cw-*
coordination names are reserved. Invalid caller paths are invalid-input;
corrupt on-disk evidence is storage.

## Reads and removal

readBounded(parent, name, maxBytes) returns a present buffer and file
identity, including for an empty file, or a proven missing result. It checks
the stat size before reading, caps reads at the requested limit plus one overflow byte, rejects special files
and hard links, and rechecks the opened descriptor, path and parent.

Before removeDurably, capture immutable evidence containing both
parentIdentity and the file identity; optionally bind exact content with
{ bytes, sha256 }. Reuse the same evidence after reopening the parent for a
retry. A successful removal or already-absent result follows a sync and
identity check of the original parent. A substituted directory or file is a
storage failure. Admission snapshots the evidence, and removal rechecks the
file after any wait at the unlink boundary.

## Transactions and replacement

withBoardArtTransaction(root, callback, options) serializes work for one
origin. options.timeoutMs is an integer from 0 through 30,000 milliseconds;
the default is 3,000. Zero expires before callback entry. Invalid values are
invalid-input; acquisition expiry is transaction-timeout. Recursion for
the same origin is rejected.

Claims are retained under `.cw-claims` in flat, private token namespaces. The
genesis slot and each owner have one immutable `.cw-next/claim` successor
reference. A new private owner namespace carries its full PID and random token;
the reference binds the full identities at both ends of the handoff. A
successor confirms a visible `.cw-released` marker by syncing the verified
predecessor and rechecking the marker and claim identities. An exact ESRCH
probe followed by claim and slot rechecks also authorizes acquisition. EPERM
and uncertain probes leave the claim in place without independent proof.
Staging creates the owner and its private construction directory exclusively
in the claims directory. Bounded checkpoints bind the PID, token, and
creation identities as each slot is built. An exact ESRCH probe lets a
successor reclaim verified partial stages and unpublished owners. Recovery
preserves stages and children whose creation identities are unproved.
Cleanup retains the original checkpoints until the last removal is durable.
Same-process cleanup uses the path identity captured before each open and
confirms each containing-directory sync.

After acquiring the owner and successfully reconciling cache evidence, the
transaction syncs a complete staged anchor and atomically publishes it as a
monotonic `.cw-anchor-*` naming that exact owner identity. Durable anchor
publication precedes retirement, so a crash during compaction resumes from
the newest durable anchor. Older anchors retire in place using a durable proof
of the original directory and record identities.
The release proof of the anchored predecessor remains intact until the next
transaction has durably retired its dependent evidence. While the releasing
owner confirms its marker, compaction keeps the original claim and release
proof available. The published retirement checkpoint name binds its own
inode and the inode of its retirement record. That record binds the original
claim inode and marker identities. Cleanup checks each
surviving directory against those identities on retry. Pin cleanup has its
own retry and cannot invalidate a confirmed release. A failed release retains
proof that work drained for the exact origin and claim. A later same-process
call uses that proof to acquire the predecessor's regular successor slot and
makes its release durable under the new claim before recovery. The slot rename
establishes ownership, so individual publication failures and deadline expiry
after the rename still require settlement. Reconciliation or compaction failure also attempts
durable release before returning. If release also fails, the typed storage
wrapper preserves both failures through `callbackError` and
`finalizationError.cause`.

openBoardArtParent(tx, …), readBounded and removeDurably on a transaction
parent, and replaceBoardArtFile register their work synchronously. The wrapper
closes admission immediately on a synchronous return or when a returned
promise settles, then drains every registered operation.
When the callback fulfilled, the first rejected operation in registration
order becomes the primary error, even if the callback caught it. A rejected
callback takes precedence. Every owned parent close is attempted in
registration order, followed by durable release. One finalization failure is
the exact finalizationError.cause; multiple failures are retained in an
AggregateError in close order followed by release, preserving non-Error
values and nested aggregates. If primary work and finalization both fail, the
typed wrapper carries callbackError, finalizationError, and
cause === finalizationError.

replaceBoardArtFile(tx, path, bytes, { guard }) validates and snapshots its
input synchronously before suspension. The guard receives only the numeric
coexisting-byte peak (oldBytes + newBytes); false declines before intent
publication. The initial empty intent stage lives in the verified claim
directory. The writer checkpoints the exact claim and stage identities and
syncs the claim before moving the stage to the origin for marker creation.
A successor can authenticate and remove the exact empty stage after an
interruption. An unproved or substituted occupant blocks callback admission.
Intent is published before exclusive scratch creation. Scratch
identity is bound before writing, and the staged file is synced and verified
against its recorded identity, length, and digest before same-parent rename.
The target parent is synced before evidence retirement. A failure
may leave evidence for the next transaction to reconcile. Do not infer that a
failed call left the target unchanged.
Replacement and durable removal share one mutation slot. An overlapping call
registers a rejection with the transaction. If replacement publication or an unlink leaves durability
uncertain, further caller mutations must wait for the next transaction.
Reconciliation authenticates and settles replacement evidence before
callback admission.

Intent publication starts in a private slot under the exact claim. Chunk
construction keeps an empty staging slot until its proof binds the marker's
original identity. Recovery can discard a verified unpublished unit and
preserves unrecognized occupants. Scratch binding seals its marker separately
before any write.

The identity-bound unit retains its path and inode throughout retirement.
Each phase starts in an exclusive staging slot. Moving that directory to a
checkpoint name that includes its creation identity publishes the phase.
A staging occupant without that binding blocks recovery. The `replacement-active` phase publishes the full
intent. The `replacement-retiring` phase follows target-parent sync and a
verified settled outcome. Cleanup records whether the rename applied, checks
the exact target and scratch state, and syncs the unit and origin before
removing any payload marker. Sealed proofs retain the intent and binding through
interrupted marker removal. Cleanup rechecks the outcome before publishing the
final `.done` checkpoint, which stays durable until the earlier checkpoints
and payload proofs have retired.

Success requires syncing the original origin directory and rescanning all
evidence locations, including unpublished intents. Compaction repeats this
check before advancing the anchor and immediately before removing release
proof. An independent retirement record binds the original claim checkpoint
and member identities before in-place claim cleanup. If evidence reappears
after the anchor advances, recovery can authenticate it with the retained
release. Mismatched or unexpected entries block callback admission.
