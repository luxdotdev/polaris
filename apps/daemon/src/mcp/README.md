# Per-session Polaris MCP

Create one scoped `mcpHttp(commands, port)` listener per Host, with `McpTokens.layer(<private Polaris home>/mcp.sqlite)`. The listener binds only `127.0.0.1`; the Daemon passes `"stable"`, so it rebinds the port it last bound (kept in `mcp.sqlite`) and moves only when another process holds it: a Codex thread still loaded in app-server keeps its first URL across a restart (ADR 0121, ENG-1078). A number binds exactly that port; 0, ephemeral, is for tests. It handles JSON Streamable HTTP requests; GET and DELETE return 405, with no idle SSE connection or per-session process. Origin and URL Host checks reject browser-origin and DNS-rebinding requests. Request bodies are bounded at 1 MiB.

`attachConstellation(binding, origin, commands)` issues a random 256-bit token and delivers its URL only through the Harness's instruction/configuration fields. SQLite stores the SHA-256 hash and the session/Constellation/Attempt binding, never the raw token. The database is private (0600). Existing URLs survive a token-store restart. Rebuilding a Harness attachment issues a new URL; do not revoke on ordinary Harness scope close or a session going Dormant.

`revokeMcpBindings(event)` consumes committed events (and may be replayed): Attempt accept/reject/settle, session archive, Lead handover and a Constellation's archive (for its workers) revoke the matching credentials. A Constellation's Lead is never revoked by its completion or archive: `closeLeads` rebinds its Lead and Plain credentials to `Lead { constellationId, next }`, a fresh id. The same URL then lists the same Lead tools: `plan` with `start` creates the next Constellation under `next`, and the other tools still name the closed one, so they return its `E-COMPLETED`/`E-ARCHIVED` finding while `status` and history still read. Once the start commits, `advanceLeads` (from the `plan` call itself, and again from `ConstellationStarted`) moves the credential onto it. A `plan` start that attaches the caller as Navigator (ADR 0122) rebinds its credential as `Navigator { constellationId, workspaceId }` instead (`leadStarted` reads the graph; a session opened later gets it from the graph too): `status`, `message_lead`, `request_handover` (the Lead's own HandOver, submitted as the Navigator; the new Lead's Starter is the Navigator), and `answer`, `escalate`, `message_user` through `attachNavigatorHooks`, pending (`E-NAVIGATOR-PENDING`) until attached. `mcpHttp` attaches `answer` and `escalate` (`tools/navigatorQuestions.ts`): each resolves the short Task id to its Attempt and submits `Answer` or `Escalate` as the Navigator, and the decider checks who may. `mcpHttp` attaches `message_user` (`sessions/messageUser.ts`): `update` returns at once, shown by its own tool call item with no notification; `decision` opens a Daemon-owned `question` approval through the Engine's `askUser` (`engine/userDecisions.ts`, ids `navigator-decision-…`, never forwarded to the Harness), so it shows in Needs You and pushes, and returns the user's answer. `closeLeads` leaves it, and `NavigatorReleased` returns it to `Plain` with a fresh id. Catalog reads resolve the current binding and Developer Mode afresh. HTTP remains stateless (no `tools/list_changed` push); a Harness refreshes its catalog on reconnect. Claude's in-process catalog and calls resolve the current binding on every request. Wire this into E's `afterCommit` and session archive integration. Claude's in-process callbacks check the same revocation store before each call. E must reauthorize the current role under its commit lock; a tool catalog's role is only an exposure limit.

`ConstellationCommands` is structurally compatible with E's `Constellations` service: `command({kind:"session",sessionId}, commandId, command)`, `status(binding, constellationId, json, view?)` (`view` narrows by `since`, `task` and `openOnly`), `resolve(binding, constellationId, kind, name)`, and `logbook.read(binding, scope)` (a Task's Logbook, L1's read with its access rule). The adapter binds Constellation and Attempt ids itself and rejects caller-supplied role/identity fields. Friendly Host, model, worker-session and Task references resolve through E's catalog interface. The exported `unavailableCommands` fails explicitly until the real service is wired; it never claims a command succeeded.

Lead tools: plan, dispatch, review, answer, message, logbook_read, logbook_note, status, set_state, read_worker. Worker tools: block, progress, waiting_on, ask, claim, propose, message, logbook_read, logbook_note, status. Every catalog also has wait_for_command, notify and the history tools sessions, search_history, read_history and origins (see `tools/README.md`). Review names a Task's latest Attempt and requires a revision; plan edit/cancel use Task revisions. Domain findings remain MCP `isError` results with their graph slice and current revision. The adapter never grants a worker approval, merges git branches or validates a Claim's git state: those are E/W/L's command-side responsibilities.

The transport supports the installed MCP clients' 2025 Streamable HTTP revisions with JSON responses and no session ids. Tests connect the actual MCP SDK client through HTTP and in-memory Claude transports, exercise referenced Claim schemas, restart/revocation, role spoofing, malformed requests and loopback restrictions.

The shared Data-tool tail also exposes read-only `traces`, `trace` and `span` on Plain, Lead and
Worker bindings, including HTTP and Claude in-process transports. `sessions/traces.ts` resolves the
caller through the Host's existing TraceSessions/TraceRuntime services and reads its TraceStore; it
creates no second store or receiver. See `docs/specs/traces-tools-v1.md` for inputs, summary ordering,
16,000-character text caps, structured results and actionable errors. Database Spans use DataSources
only to name a unique matching target; inspecting a Span never connects to a database or pins a Trace.

Developer Mode inspection (`inspection/`, ENG-1025): `daemon_logs {lines?, stream?}` reads the
latest 1–200 lines (default 50, stdout; stderr optional) from this Host's service logs. It seeks
at most 64 KiB and returns at most 12,000 characters with credential syntax scrubbed.
`desktop_view {}` asks the last connected Desktop App for a fresh renderer snapshot: window
ids, titles, focus and bounds, plus visible UI text and control structure. Input values,
editable drafts and hidden elements are excluded. The response is capped at 16,000 characters.
Both tools carry `readOnlyHint` and are absent while Developer Mode is off; cached calls check
again before and after the read. Sessions and other user-state reads remain available.
Self-Traces use the existing trace tools (`scope: self`), and Daemon Sources the existing Data
tools, with their existing Developer Mode and Polaris Workspace checks.

The snapshot relay uses user-gated `inspection.watch` / `inspection.respond` RPCs, capability
`developer-mode.inspection`. A response belongs to the connection offered its request. A read
expires after five seconds; disconnect and cancellation release pending reads. There are at
most 32 pending reads and 32 queued requests per connection, with no polling or idle timer.
Multiple Desktop Apps use last registration order; Mobile Apps do not register. The Desktop
App executes only the fixed, bounded snapshot function in an isolated renderer world.
