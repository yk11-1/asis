# Planner Block 1 invariants

The [breaker suites](breaker/breakers.test.ts) and [canary](../../../scripts/planner-block1-canary.ts) exercise the unified S1/S2 Inbox server over loopback in scratch directories. Suite 5 starts the Inbox CLI through `ensureUnifiedServer`. The canary checks the SHA-256 of the source README against the stored round and served document before and after restart, checks that the generated `.env` is refused, and verifies scratch cleanup.

The HTTP contract follows `490d08b20`. Plan details return persisted `threadBindings`. `currentRound`, `rounds/:version` and version-conflict responses expose round bytes in `content`. The plan's `rounds[]` contains metadata only. Each successful gate submission opens a distinct gate and emits `gate.opened`, including submissions that deduplicate the round. SSE frames carry the original event object with IDs at `plan.id` and, for gate events, `gate.gateId`. Wait responses omit `feedback` when it was omitted in the decision and preserve supplied text and annotations.

S3 caught two S1/S2 bugs. An HTTP submission with no thread ID no longer inherits the Inbox starter's ambient thread. On restart, the unified server clears persisted active gate pointers and moves affected `waiting` plans to `active`. Reconciliation failures are logged and Inbox startup continues.

| ID | Suite | Pass condition |
| --- | --- | --- |
| I1 | 1 | Linked Git worktrees and symlinks share their canonical project's ID despite injected Git environment variables. Distinct repositories have distinct IDs. |
| I2 | 1, 7 | Independent threads at the same path have distinct plans unless explicitly linked. An omitted HTTP thread creates no binding to the server starter. |
| I3 | 7 | Changed bytes advance the version by one and preserve the previous round. Replaying identical bytes preserves the version and reports `isNewVersion: false`. Separate round reads match their submitted SHA-256 hashes. |
| I4 | 7 | Explicit continuation or `PATCH bindThread` preserves the plan and project IDs across accounts. Codex and Antigravity bindings are provider-scoped. In the provider-scoped scenarios, an unscoped binding appears only when explicitly patched. |
| I5 | 2 | Five concurrent submissions have distinct gates. Two decisions reach only their own waiters, one with omitted feedback and one with exact supplied feedback. The other three waiters and their gate pointers remain pending. |
| I6 | 3 | Revisions v1 and v2 each open a gate for the same plan. A decision on v2 with stale `expectedVersion: 1` returns `409 version_conflict`, version 2 and the full current round. The v1 waiter receives `409 gate_superseded` when v2 opens. The v2 gate stays open through the conflict, then accepts a decision at version 2. Malformed expected versions return `400`. |
| I7 | 3 | Sixteen concurrent valid decisions on one gate produce exactly one `200` and fifteen `409` responses with `gate_closed` or `decision_in_progress`. The waiter receives the winning decision, including its feedback and annotations. |
| I8 | 4 | The ready and gate-open SSE events arrive in under 100 ms each. Closing a subscriber leaves the gate waiting, and a replacement subscriber observes its resolution. |
| I9 | 3, 4 | A dropped or killed waiter orphans its gate and clears the active pointer only if it still names that gate. A late decision receives `409 gate_closed`. Rounds survive, and unrelated waiters stay pending. |
| I10 | 7 | A decision recorded before the first waiter connects is returned immediately with the recorded version, outcome and optional fields. |
| I11 | 5 | Five cold-start contenders share one live Inbox PID and port. A stale lock and registry recover to one new Inbox. Shutdown aborts active contenders and reaps the test's Inbox children. |
| I12 | 6 | Gate open and wait require bearer authorization and reject browser provenance. Foreign host, disallowed origin and proxy provenance are rejected without mutating plan or gate state. Encoded routes cannot bypass those checks. |
| I13 | 6 | Document reads are confined to the allowed root at a path-component boundary. The checks refuse NUL, sibling paths, escaping symlinks and dotenv files, and preserve the bytes of allowed files. |
| I14 | 8 | Malformed JSON returns `400`, bodies above 10 MiB return `413`, and unknown routes return `404`. Unknown top-level fields are ignored and opaque annotation keys stay confined to the decision. `Object.prototype` and later health and plan responses remain unaffected. Restart preserves plan bytes and metadata and starts with no live gates. Inbox still starts if Planner reconciliation cannot write. Scratch guards refuse real data paths and prevent connections to ports 45283 and 59812. |
