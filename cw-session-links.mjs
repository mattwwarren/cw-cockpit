const ACTIVE = new Set(["active", "idle", "backgrounded"]);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SURFACE = /^[0-9a-f]{8}$/;
const empty = () => ({ worker: null, parent: null });
/** @typedef {Record<string, unknown>} SessionRow */
/** @typedef {{cwSessionId: unknown, label: string, claudeSessionId: string | null, surfaceRef: string | null}} LinkIdentity */
/** @typedef {{surfaceRef: string, expectedSessionId: string, binding: unknown[]}} LinkTarget */
/** @typedef {{worker: LinkIdentity | null, parent: LinkIdentity | null}} LinkPair */
/** @typedef {{worker: LinkTarget | null, parent: LinkTarget | null}} TargetPair */
/** @param {unknown} value @returns {value is SessionRow} */
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
/** @param {unknown} status */
const isActive = (status) => typeof status === "string" && ACTIVE.has(status);
/** @param {SessionRow} row @returns {LinkIdentity} */
const identity = (row) => ({
  cwSessionId: row.id,
  label: typeof row.name === "string" && row.name.trim() ? row.name : "(unnamed)",
  claudeSessionId:
    typeof row.claude_session_id === "string" && UUID.test(row.claude_session_id) ? row.claude_session_id : null,
  surfaceRef: typeof row.surface_ref === "string" && SURFACE.test(row.surface_ref) ? row.surface_ref : null,
});

/** Exact, fail-closed worker/parent join. The caller owns freshness and bindings. */
/**
 * @param {{ticketId: string, client: string, peekRows: unknown[], sessions: unknown[]}} input
 * @returns {{state: "verified" | "ambiguous" | "absent" | "stale", current: LinkPair, targets: TargetPair}}
 */
export function resolveSessionLinks({ ticketId, client, peekRows, sessions }) {
  const matching = peekRows
    .filter(isObject)
    .filter((row) => String(row.ticket ?? "?") === ticketId && String(row.client ?? "?") === client);
  if (matching.length > 1) return { state: "ambiguous", current: empty(), targets: empty() };
  const row = matching[0];
  const sessionId = row?.session;
  if (sessionId === null || sessionId === undefined || sessionId === "" || sessionId === "-")
    return { state: "absent", current: empty(), targets: empty() };
  if (typeof sessionId !== "string") return { state: "ambiguous", current: empty(), targets: empty() };
  const sessionRows = sessions.filter(isObject);
  const workers = sessionRows.filter((item) => item.id === sessionId);
  if (workers.length !== 1)
    return { state: workers.length ? "ambiguous" : "absent", current: empty(), targets: empty() };
  const worker = workers[0];
  if (worker.client !== client || (worker.is_orchestrator !== undefined && worker.is_orchestrator !== false))
    return { state: "ambiguous", current: empty(), targets: empty() };
  if (!isActive(worker.status)) return { state: "stale", current: empty(), targets: empty() };
  const workerIdentity = identity(worker);
  const workerRefCount = sessionRows.filter((item) => item.surface_ref === worker.surface_ref).length;
  if (workerRefCount !== 1 || !workerIdentity.surfaceRef) workerIdentity.surfaceRef = null;
  const workerTarget =
    workerIdentity.surfaceRef && workerIdentity.claudeSessionId
      ? {
          surfaceRef: workerIdentity.surfaceRef,
          expectedSessionId: workerIdentity.claudeSessionId,
          binding: [worker.id, worker.started_at ?? null, workerIdentity.claudeSessionId, workerIdentity.surfaceRef],
        }
      : null;
  /** @param {"ambiguous" | "absent" | "stale"} state */
  const workerOnly = (state) => ({
    state,
    current: { worker: workerIdentity, parent: null },
    targets: { worker: workerTarget, parent: null },
  });

  const forward = worker.parent_session_id;
  const claims = sessionRows.filter(
    (item) => Array.isArray(item.worker_session_ids) && item.worker_session_ids.includes(worker.id),
  );
  if (claims.some((item) => item.id !== forward)) return workerOnly("ambiguous");
  if (forward === null || forward === undefined || forward === "")
    return workerOnly(claims.length ? "ambiguous" : "absent");
  if (typeof forward !== "string") return workerOnly("ambiguous");
  const parents = sessionRows.filter((item) => item.id === forward);
  if (parents.length !== 1 || parents[0] === worker) return workerOnly(parents.length ? "ambiguous" : "stale");
  const parent = parents[0];
  if (
    parent.worker_session_ids !== undefined &&
    (!Array.isArray(parent.worker_session_ids) || parent.worker_session_ids.some((id) => typeof id !== "string" || !id))
  )
    return workerOnly("ambiguous");
  const parentClaims = Array.isArray(parent.worker_session_ids)
    ? parent.worker_session_ids.filter((id) => id === worker.id).length
    : 0;
  if (
    parentClaims > 1 ||
    (Array.isArray(parent.worker_session_ids) && parent.worker_session_ids.length > 0 && parentClaims !== 1)
  )
    return workerOnly("ambiguous");
  if (parent.is_orchestrator !== true) return workerOnly("ambiguous");
  if (!isActive(parent.status)) return workerOnly("stale");
  const parentIdentity = identity(parent);
  const parentRefCount = sessionRows.filter((item) => item.surface_ref === parent.surface_ref).length;
  if (parentRefCount !== 1 || !parentIdentity.surfaceRef) parentIdentity.surfaceRef = null;
  const parentTarget =
    parentIdentity.surfaceRef && parentIdentity.claudeSessionId
      ? {
          surfaceRef: parentIdentity.surfaceRef,
          expectedSessionId: parentIdentity.claudeSessionId,
          binding: [
            parent.id,
            parent.started_at ?? null,
            parentIdentity.claudeSessionId,
            parentIdentity.surfaceRef,
            worker.id,
            worker.started_at ?? null,
            forward,
            parentClaims === 1,
          ],
        }
      : null;
  return {
    state: "verified",
    current: { worker: workerIdentity, parent: parentIdentity },
    targets: { worker: workerTarget, parent: parentTarget },
  };
}
