/** @typedef {Record<string, unknown> & {id: string, status: unknown, worker_session_ids: unknown[]}} SessionCandidate */
/** @returns {{tasks: Record<string, unknown>[], peek: Record<string, unknown>[], sessions: SessionCandidate[]}} */
export function makeLinkCandidates() {
  const worker = {
    id: "cw-worker-0001",
    name: "client-a/impl",
    client: "client-a",
    status: "active",
    is_orchestrator: false,
    surface_ref: "11111111",
    claude_session_id: "11111111-1111-4111-8111-111111111111",
    parent_session_id: "cw-parent-0001",
    worker_session_ids: [],
    started_at: "2026-12-12T00:00:00Z",
  };
  const parent = {
    id: "cw-parent-0001",
    name: "parent",
    client: "client-a",
    status: "idle",
    is_orchestrator: true,
    surface_ref: "22222222",
    claude_session_id: "22222222-2222-4222-8222-222222222222",
    worker_session_ids: [worker.id],
    started_at: "2026-12-11T00:00:00Z",
  };
  return {
    tasks: [{ ticket_id: "59", client: "client-a", status: "running", stage: "impl", attempts: 2 }],
    peek: [{ ticket: "59", client: "client-a", session: worker.id, recommend: "WAIT" }],
    sessions: [worker, parent],
  };
}
