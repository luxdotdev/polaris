# Shared Memory pilot contract

[ENG-1278](https://linear.app/luxdev/issue/ENG-1278) · [Research and benchmarks](../../../../docs/research/shared-memory.md)

One Host, no sync or automatic extraction from Turns. The Host Setting `sharedMemory.enabled` defaults to `false`; only a Desktop App with user access may change it. `shared-memory` in `hello` means the Daemon implements the RPCs, not that the setting is on. The contract-only Daemon returns `Unsupported` and does not advertise the capability. Opening an idle Daemon must not open a lesson database or start a timer.

## Records and mutations

- `LessonId` is `L-<n>`, unique on one Host and never reused. `LessonScope` is `Host` or `Workspace { workspaceId }`. Creation binds the scope and the original `LessonSourceTurn { sessionId, turnId }`; edits cannot change either. `updatedBy` identifies the latest writer, independently of the original Turn. Resolve the source from the authenticated Agent Session's current Turn, not from lesson input.
- A revision starts at 1 and advances on every edit or forget. `revise` and `forget` require `{ id, expectedRevision }` and compare and write atomically. A missing, forgotten or out-of-scope lesson is not returned. A conflict means re-read before another attempt, not retry with an incremented revision.
- Workspace creates and ordinary in-scope agent edits and forgets can apply immediately. A Host-wide create always needs a one-off owner Approval of its exact scope and content; `scope: "host"` requests this, it does not authorize it. A user edit marks the lesson `user-protected`. An agent mutation of a protected lesson returns `approval-required` with the exact `MemoryApprovalChange`: Host scope and new title/body, saved lesson and replacement title/body, or the saved lesson that would be forgotten. The adapter asks the user about that exact change, then checks eligibility again and passes the unchanged snapshot to `applyApproved`. The store rechecks scope, duplicate protection and, for an existing lesson, the same lesson and revision; an intervening edit invalidates the Approval. A user-protected lesson remains protected after an approved edit.
- A forget removes the body and title from future reads, search and briefs. Keep only the non-readable metadata needed to retire its ID and block stale recreation. A new ID is not a bypass for a user edit or forget: retain scoped fingerprints of superseded content and the normalized lesson key, including old keys when an edit renames a lesson. Do not promise recognition of arbitrary paraphrases or erasure from prior Turns.
- Deduplicate identical mutating retries with `requestId` under the authenticated caller and operation. A duplicate must not reopen an Approval or reapply a write, nor return forgotten content from its receipt.

## Reads and entry points

- `SharedMemory.search(reader, input)` lists when no query is given; otherwise it returns bounded lexical matches. Defaults to 10 results, maximum 20; `truncated` tells the caller to narrow the query. Responses carry summaries, provenance and revisions, not every full body. `read(reader, { id })` opens one lesson. An Agent Session sees only Host lessons and lessons in its own Workspace. The Desktop App can select a Workspace; `workspaceId: null` selects only Host lessons.
- `SharedMemory.brief(reader)` returns `{ markdown }` of at most 4,000 characters (empty string when no lesson is selected). Startup and `memory.preview` call the same generator over the same visible lessons; the preview does not reformat it. Harness delivery may wrap it in its instructions, but must not supply a second selection or rendering of lessons. Current user instructions, Workspace rules and permissions outrank every lesson.
- `SharedMemoryEligibility.forSession(sessionId)` is the one Daemon policy shared by MCP and startup. Resolve current eligibility from the setting, trusted local identity, privacy, and Inspector and paired Sweep restrictions. Refuse unknown facts rather than treating them as eligible. Recheck at each MCP call (including cached catalogs), after any Approval, and before startup delivery. No context is loaded on resume. A write requires a current source Turn. Only `forSession` may produce the context for an Agent Session.
- Before delivering nonempty private startup or MCP recall text, call `SharedMemoryEligibility.recordExposure(sessionId)`. It rechecks eligibility and commits a durable fence ordered with all operations that could Share that Agent Session, including effective Constellation Shares and later expansions. On refusal, disclose no memory. No result means no fence, and turning off the pilot does not remove a fence already recorded.
- The local Polaris MCP descriptors are in `../mcp/tools/memoryCatalog.ts`: `recall { id }` or `{ query?, limit? }`; `remember { title, body, scope?, requestId? }` or `{ id, expectedRevision, title, body, requestId? }`; `forget { id, expectedRevision, requestId? }`. A new lesson defaults to Workspace. Host scope requires a one-off owner Approval. No request carries an actor, an Approval, a source Turn, a Host ID or a target Workspace ID.
- The enrolled Desktop App alone can call `memory.search { workspaceId, query?, limit? }`, `memory.read { workspaceId, id }`, `memory.preview { workspaceId }`, `memory.revise { id, expectedRevision, title, body, requestId? }` and `memory.forget { id, expectedRevision, requestId? }`. Owner mutations cannot be manufactured by MCP or by a field in an RPC.

## Implementation handoff

| Task | Owns |
| --- | --- |
| P | `SharedMemory` implementation and database, compare-and-write, protection and receipts, one brief generator. |
| M | Live `forSession`, local MCP list/call (including `recordExposure`), output and error formatting, exact Approval continuation. |
| R | Desktop RPC handlers and production capability announcement; user authority is from the connection. |
| H | Fresh Harness delivery using the same eligibility and `SharedMemory.brief`; implements `recordExposure` and ordering with the Share boundary. |
| U | Settings and the `MEMORY.md` navigator using the typed Desktop RPCs. |
| T | Disposable verification fixtures; live tests wait for the real service and its adapters. |

If the exposure fence needs a new semantic Engine event or changes protected lifecycle behavior, agree the design with the Lead and update the Quint spec mapping and model-based coverage as required by `AGENTS.md`.
