# MCP tool review, December 2026 (ENG-1227)

A review of every MCP tool Polaris itself serves against the `mcp-design` skill (`.agents/skills/mcp-design/SKILL.md`): name, description, input schema, result text, errors and their fixes, annotations, `requestId`, and catalog size. `polaris_browser` and `polaris_desktop` (an external library) are out of scope. No tool code changed in this task.

Findings are ranked most severe first. **High**: a fresh model is likely to fail, misuse the tool, or act twice. **Medium**: it costs the model a retry, a guess or a large share of its context. **Low**: polish. Every finding names its file and line at base `10fde0e0c`, the rule it breaks, what a fresh model does wrong, and the smallest fix. The fixes are grouped into batches at the end, each sized to be one task.

Findings on the `plan` tool and the `E-IDEMPOTENCY` fix texts are tagged **[in flight]**: ENG-1226 and ENG-1224 are changing that code now, so those tasks should take them, or a later one should take what they leave.

## What was reviewed

| Server | Tools | Defined in | Served |
|---|---|---|---|
| Polaris MCP, Lead (and Plain) | `plan`, `dispatch`, `review`, `answer`, `message`, `loop`, `retarget`, `logbook_read`, `logbook_note`, `status`, `set_state`, `read_worker` | `apps/daemon/src/mcp/tools/{lead,inputs,logbook,session}.ts` | stateless JSON Streamable HTTP on loopback (`mcp/http.ts`), Claude in-process |
| Polaris MCP, Worker | `block`, `progress`, `waiting_on`, `ask`, `claim`, `propose`, `message`, `logbook_read`, `logbook_note`, `status` | `tools/{worker,claimInput}.ts` | same |
| Polaris MCP, Inspector | `verdict` | `tools/inspector.ts` | same |
| Polaris MCP, Navigator | `status`, `message_lead`, `answer`, `escalate`, `message_user`, `request_handover` | `tools/navigator.ts` | same |
| Polaris MCP, every catalog | `docs`, `wait_for_command`, `notify`, `request_secret`, `sessions`, `search_history`, `read_history`, `origins`, `settings`, `send_request`, `sweep_start`, `vulnerability_record`, `vulnerability_update`, `sweep_finish`, `vulnerabilities`, `vulnerabilities_import`, `visualize` | `tools/index.ts:224-241`, `tools/*.ts`, `mcp/sessions/*.ts` | same |
| Polaris MCP, Data, Traces, Profiles, Exposure | `data_sources`, `describe`, `query`, `execute`, `traces`, `trace`, `span`, `trace_stats`, `trace_errors`, `trace_capture`, `trace_compare`, `compare`, `profile`, `exposure` | `tools/{data,traces,profile}.ts`, `apps/daemon/src/exposure/tool.ts` | same |
| Polaris MCP, Developer Mode | `daemon_logs`, `desktop_view` | `mcp/inspection/catalog.ts` | same |
| Remote catalog (Polaris Gateway) | `hosts`, `delegate`, `session` | `apps/gateway/src/mcp/catalog.ts`, `packages/protocol/src/remoteAgents.ts:350-366`; Host side `apps/daemon/src/mcp/remote/` | `apps/gateway/src/mcp/http.ts`: stateless JSON, POST only, no SSE |
| Docs MCP Server | `docs` | `packages/docs/src/tool.ts`, `apps/site/lib/docs-mcp/index.ts` | `apps/site/app/docs/mcp/route.ts`: stateless JSON, POST only, no SSE |
| `polaris_simulator` | `simulator_list`, `_open`, `_snapshot`, `_tap`, `_press`, `_type`, `_swipe`, `_scroll`, `_screenshot`, `_launch`, `_openurl`, `_close` | `apps/daemon/src/harness/simulator/tools.ts` | loopback JSON-RPC (`harness/simulator/http.ts`), Claude in-process |
| `polaris mcp-gateway` (stdio, for Antigravity CLI) | `search`, `describe`, `call` | `apps/daemon/src/cli/mcpGateway/tools.ts` | stdio |

`harness/acp/{toolServers,mcpServers}.ts`, `harness/opencode/clientMcp.ts` and `harness/claude/{constellation,simulator}.ts` only pass the tools above through, and were not reviewed separately.

**Transport.** Every HTTP server already follows the skill: stateless, JSON responses, no SSE, no idle connection.

**Catalog size.** A Lead or Plain session loads about 42 Polaris tools. This worker session lists 43. Several findings below (M24, M25, M26) are about cutting that.

## High

**H1. `claim`: a Verified receipt needs ids no tool shows.**
`apps/daemon/src/mcp/tools/claimInput.ts:9-12`; description `tools/worker.ts:115`.
- *Rule:* ids the model passes are short and human-shaped; infer what the Host knows.
- *What goes wrong:* a Verified receipt is `{label, hostId, sessionId, turnId, itemId}`. No transcript renderer (`mcp/sessions/transcript.ts:33-39`, used by `read_history` and `read_worker`) prints a Turn or item id. So a worker invents ids, which are refused as `E-RECEIPT-UNKNOWN`, or falls back to Reported receipts. The Verified tier is effectively unreachable over MCP.
- *Fix:* drop `hostId` and `sessionId`; they are the caller's own. Accept `{label, command}` and match the newest completed `CommandExecution` with that command in the worker's session (the `recordedChecks` lookup exists). Or print `item <id>` beside each command in `wait_for_command` and the transcript, and accept `{label, itemId}`.

**H2. `claim`: inputs the server already knows are required.**
`claimInput.ts:25-36` (over `packages/protocol/src/constellation/domain.ts:426-437`).
- *Rule:* code works out what the Host can infer.
- *What goes wrong:*
  - All ten fields are required, including six arrays that are usually empty. Leaving one out is `E-INPUT` and a retry.
  - `branch` is the Attempt's own branch; `E-CLAIM-HEAD` already names it.
  - `commits` follows from base and head.
- *Fix:* fill `branch` from the Attempt and `commits` from `base..head`, and default every array to `[]`. Only `head`, `receipts` and `summary` stay required.

**H3. `review` Accept asks for what the Claim already holds.**
`apps/daemon/src/mcp/tools/inputs.ts:19` (`R.Accept.fields`); description `tools/lead.ts:134`.
- *Rule:* infer what the Host knows.
- *What goes wrong:*
  - `mergedHead` must equal the claimed head; `E-MERGED-HEAD` even quotes the right value.
  - `receipts` is required, though Accept already merges in the Claim's own receipts (`constellation/attempts.ts:499`).
  - The description says "with receipts", and status JSON offers `checks` "as Accept takes them", so Leads copy the worker's receipts back.
  - Accept receipts use the nested `{_tag, label, item}` shape while `claim` takes the flat one.
- *Fix:*
  - Make `mergedHead` optional, defaulting to the claimed head; when given, keep it as a guard.
  - Make `receipts` optional, default `[]`, described "Extra receipts from your own checks; the Claim's are already counted."
  - Accept the flat receipt shape.

**H4. `review` SendBack requires a worker placement.**
`inputs.ts:31` (`worker: FriendlyWorker`).
- *Rule:* defaults the Host can infer.
- *What goes wrong:* the common case is "the same worker again", but the Lead must restate a placement. Models guess `{host: "local"}` and get a fresh session that has lost the worker's context.
- *Fix:* make `worker` optional, defaulting to `{session: <the Attempt's session>}`, described "Omit to send it back to the same worker."

**H5. `status` tells a worker to take Lead actions.**
`apps/daemon/src/constellation/service.ts:77-84` (`nextAction`); the worker's `status` at `mcp/tools/index.ts:128-142`.
- *Rule:* results the model can act on.
- *What goes wrong:* a worker's status ends `Next: Review the pending claims.` or `Next: Dispatch ready tasks or update the graph.`, using tools it doesn't have, and gets `E-NO-TOOL`. The shared description also says "updates arrive as Lead Turns".
- *Fix:* make `nextAction` depend on the binding. A worker gets "Continue your Task; claim when your branch holds the work." Give the two roles their own description.

**H6. `plan`: a Navigator's start refusal names a field the schema lacks (ENG-1230) [in flight: ENG-1226].**
`apps/daemon/src/constellation/plan.ts:113-116` vs `apps/daemon/src/mcp/tools/lead.ts:77-83`.
- *Rule:* errors that say what to do next; the schema is the interface.
- *What goes wrong:* `E-NAVIGATOR-GRAPH`'s fix is "Start with name, workspaceId and brief only; put the Tasks you want in the brief". But `plan`'s `start` accepts only `name`, `workspaceId` and `settings`. A model that follows the fix gets `E-INPUT` for an unknown `brief` and has no path left.
- *Fix:* add `brief` (an optional non-empty string, described "The new Lead's brief; a Navigator's start takes this instead of operations") to `start` and pass it through to the started Lead. Otherwise, rewrite the fix to name a field that exists. Add a test that follows the fix text and succeeds.

**H7. `sessions` start, send and stop act twice on a retry.**
`apps/daemon/src/mcp/sessions/control.ts:98` (`CommandId.make(crypto.randomUUID())`); tool `tools/history.ts:127-155`.
- *Rule:* an optional `requestId` on anything that acts.
- *What goes wrong:* a Harness retrying after a timeout starts a second Agent Session on the same prompt, or sends the same Turn twice.
- *Fix:* wrap the tool the way `notify` is wrapped (`withRequestId`, `splitRequestId`, `ids.begin(caller, "sessions", requestId, rest)`), and pass `call.id` as the command id.

**H8. `settings list` and `get` return uncapped raw JSON.**
`apps/daemon/src/mcp/tools/settings.ts:60` (`text([JSON.stringify(value)])`).
- *Rule:* results the model can act on; budget the context.
- *What goes wrong:* on defaults, `list` is 44 settings and 20,467 characters, each with its full JSON Schema, which is over the 16,000 cap. `set` answers with a status object.
- *Fix:* have `list` return one line per setting, `key (scope) = value — description`, without schemas, capped, ending "Describe one with settings {verb: \"describe\", key}". Have `set` answer "`<key>` is now `<value>` (was `<before>`)."

**H9. Remote `session`: the `reply` field contradicts the tool.**
`apps/gateway/src/mcp/catalog.ts:85-86` vs `packages/protocol/src/remoteAgents.ts:363` and `apps/daemon/src/mcp/remote/session.ts:258-264`.
- *Rule:* descriptions say what the tool does.
- *What goes wrong:* the field says "To a session you did not start, it waits for the user's approval", but the Host refuses with `E-NOT-GRANTED`. A remote agent sends work to the user's session and then polls with `wait` for a Turn that never comes.
- *Fix:* "A new turn to send before reading. Only to sessions you started; others are refused (delegate a new one instead)."

**H10. `compare` needs an opaque TurnId that no tool prints.**
`apps/daemon/src/mcp/tools/traces.ts:437-439`; selector `packages/protocol/src/traces.ts:532-537`.
- *Rule:* ids short and human-shaped; no chain the model can't complete.
- *What goes wrong:* the selector is `{_tag: "Turn", turnId}`, but `traces` and `read_history` show only Turn numbers. The model passes `"12"`, and the description never mentions `_tag`.
- *Fix:* take Turn numbers, as `traces` does: `{turn: 12}`, `{turns: [10, 12]}`, `{trace: "4f1c9a2e"}`. Map numbers to ids in code (`mcp/sessions/traces.ts:81-83` already does).

**H11. `exposure` output is uncapped.**
`apps/daemon/src/exposure/tool.ts:129` and `:146`.
- *Rule:* budget the context.
- *What goes wrong:* every Service is listed with up to 500 routes each (`packages/protocol/src/exposure.ts:15`), and `text()` doesn't cap. One call can return tens of thousands of characters.
- *Fix:* cap at 16,000. Lead with a summary ("3 Services · 41 routes · 9 public, 4 unclear"), list public and unclear routes first, and end "N routes not shown; pass service to read one."

**H12. `polaris_simulator` output is uncapped.**
`apps/daemon/src/harness/simulator/session.ts:292-295`.
- *Rule:* budget the context.
- *What goes wrong:* `simulator_snapshot` and the plain commands return agent-device's whole stdout. A complex screen's tree runs to tens of kB, and the description says to snapshot again after every change, so each loop floods the context again.
- *Fix:* cap at about 16,000 characters with "Cut: N lines of the tree. Scroll or open a narrower screen, then snapshot again."

## Medium

### Catalog-wide (Polaris MCP)

**M1. Advertised schemas allow extra fields that decoding refuses.**
JSON Schema from `apps/daemon/src/mcp/tools/shared.ts:194-197` emits `"additionalProperties": true`; decoding uses `onExcessProperty: "error"` (`mcp/inputIssues.ts:404`). This worker's own `claim`, `progress` and `waiting_on` schemas show it.
- *What goes wrong:* the model adds a plausible field, gets `E-INPUT`, and retries.
- *Fix:* emit `additionalProperties: false` for Structs, as `data_sources` and `desktop_view` already do.

**M2. Every error ends with a Constellation footer, even on tools that have no graph.**
`shared.ts:177-191` (`errorResult`), used by `sessionTool` and `notifyTool` (`tools/session.ts:46`, `:227`).
- *What goes wrong:* every error appends `Revision: 0` and "Next: Apply these fixes and retry; read status if the graph changed." That contradicts `E-RATE` ("notify again in Ns"), `E-NOT-READY` ("Continue without waiting"), `E-START-FIRST` (status fails the same way) and logbook's `E-NOT-HERE`.
- *Fix:* add a graph-free `errorResult` that prints only `code`, `message` and `Fix:`. Drop the generic `Next:` whenever the findings carry fixes, as `closedResult` does (`revocation.ts:96-100`).

**M3. Reads are not marked `readOnlyHint`.**
`toolFactory` never sets annotations (`shared.ts:314-329`), and neither does `sessionTool` (`session.ts:32-50`). Affected: `status`, `read_worker`, `wait_for_command`, `search_history`, `read_history`. By contrast, `logbook_read`, `origins` and `vulnerabilities` are annotated.
- *What goes wrong:* in plan mode, or with per-call approval, the model needs the user's approval to read its own graph or history, so it avoids these tools.
- *Fix:* add an `annotations` option to `define` and `sessionTool`, and set `{readOnlyHint: true, openWorldHint: false}` on these tools.

**M4. Inputs lack field descriptions.**
- *Where:* Data, Traces and Profile fields have none (only `execute.requestId` does); `trace.id` and `span.trace` lose their hex pattern. `sessions` list fields `scope`, `query` and `limit` (`history.ts:62-67`) are undescribed. `send_request` `method`, `headers` and `body` (`requests.ts:20,24,25`) are undescribed. `set_state` HandOver `summary` and `interrupt` (protocol `commands.ts:112-116`) are undescribed.
- *What goes wrong:* defaults and units live only in long tool descriptions (`trace_compare` 701 characters, `trace_stats` 648, `exposure` 956), so the model guesses shapes.
- *Fix:* `Schema.annotate({description})` on each field, with its default and bounds. Then shorten the tool descriptions to when to use the tool and what it returns.

**M5. Some fixes can't be acted on by an MCP caller.**
- *Where:*
  - `E-STORE`: "Retry the command with the same id." (`constellation/service.ts:338`, `:446`)
  - `E-AUTHORITY`: "Use the current session binding." (`service.ts:165-168`)
  - "Use the Lead binding." (`attempts.ts:333`)
  - `E-LEAD`: "Choose the lead session in this workspace." (`service.ts:386-393`)
- *Fix:*
  - `E-STORE`: "Retry the same call with the same requestId."
  - `E-AUTHORITY`: "This session no longer holds these tools for this Constellation; end this Turn."
  - `attempts.ts:333`: "Only the Lead hands up a Claim."
  - `E-LEAD`: goes away once the server infers `workspaceId` (M8).

**M6. `E-IDEMPOTENCY` fixes name ids the model never sees [in flight: ENG-1224].**
`constellation/worktrees.ts:185`, `transfers/placements.ts:57,120`, `transfers/outbox.ts:163,248`, `transfers/delivery.ts:117,143`, `transfers/storage.ts:209,328,357`.
- *What goes wrong:* the texts speak of a "placement ID" and an "input ID", which are internal keys. The only key the caller controls is `requestId`.
- *Fix:* "This requestId was already used for a different call; use a new requestId (or none)."

### Constellation tools

**M7. Mutating tools replace the outcome with fixed summaries.**
`shared.ts:168` (`summary ?? result.summary`); fixed texts at `lead.ts:104, 130, 164, 185, 201, 215, 257`.
- *What goes wrong:* after a dispatch the Lead isn't told which Tasks started in which sessions; after an Accept, what merged where; after a `plan`, the new Task revisions that Edit needs. So it calls `status`. Dispatch ends "Next: Dispatch ready tasks…", which tells it to dispatch again.
- *Fix:* build each summary from the command and its result: "Dispatched A1 → session A1-worker", "Accepted A1 at abc1234; merged into main.", "Added A1 (rev 1), A2 (rev 1)." Give dispatch the next line "Workers are running; their Claims arrive as Turns."

**M8. `plan` start asks for a `workspaceId` the binding holds [in flight: ENG-1226].**
`lead.ts:80`; `E-START-FIRST` fix at `tools/index.ts:199`; `E-LEAD` at `service.ts:386-393`.
- *What goes wrong:* no tool tells the model its Workspace id, and any value other than the Lead session's own Workspace is refused.
- *Fix:* fill `workspaceId` from the binding and drop it from the input. `E-START-FIRST`'s fix becomes "Call plan with start { name } and operations []."

**M9. `plan`'s description carries the Loop grammar in every Turn [in flight: ENG-1226].**
`lead.ts:75`.
- *Fix:* keep start, add/edit/cancel and parent/group in the description. Move `loop` and `until` into the `loop` field's description.

**M10. `dispatch`: `host` is required, has one useful value, and is undocumented.**
`inputs.ts:6`; resolution and `E-REFERENCE` at `service.ts:303-312`.
- *What goes wrong:* only `"local"` or this Host's exact id resolves. A model that sends a hostname is told "Use an exact id from status", and status lists no Hosts.
- *Fix:* make `host` optional, default `"local"`, described "`local` (this Host)". Give the Host `E-REFERENCE` the fix "Use local, or omit host."

**M11. `ask`: the model invents the question id and the blocking flag.**
`worker.ts:95-112`; schema `domain.ts:389-396`; `E-QUESTION-EXISTS` at `attempts.ts:640-644`.
- *Fix:* flatten to `{text, to?: "lead", blocking?: false}`. The server mints `q1`, `q2`, … and answers "Question q2 recorded for the Lead." Have the description say what `blocking` means.

**M12. `status` JSON and `logbook_read` are uncapped.**
`shared.ts:151-171`; `logbook.ts:29-42`.
- *What goes wrong:* `status json: true` repeats the graph in `tasks`, `constellation` and `projections`. `logbook_read` without `task` writes every Brief and Claim in full. A long Constellation fills the context.
- *Fix:* cap both at 16,000 characters and say how to narrow ("40 entries left out; pass since: N or task"). Emit `tasks` alone unless more is asked for.

**M13. `set_state` doesn't state its side effects.**
`lead.ts:236-238`.
- *Fix:* add "HandOver gives the graph to a new Lead session (your Lead tools close); Archive closes every worker's tools." Describe the HandOver fields (M4).

**M14. Plain sessions list the whole Lead catalog, but only `plan` works.**
`tools/index.ts:183-203`.
- *What goes wrong:* every ordinary session carries 11 Lead tools that only answer `E-START-FIRST`, and they invite calls that fail.
- *Fix:* a Plain binding lists only `plan` plus the shared tail. The Lead tools appear once it starts (Claude's server already sends `tools/list_changed`; HTTP Harnesses re-list on reconnect).

### Session and every-catalog tools

**M15. `settings describe` is the same call as `get`.**
`settings.ts:45-47`.
- *Fix:* `describe` returns the description, type and default without the value, or leaves the MCP catalog.

**M16. `settings` errors are uncoded.**
`settings.ts:51-56` (code `"NotGranted"`, fix "Check the setting and its Grant." for every failure).
- *Fix:*
  - `E-NOT-GRANTED`: "Ask the user to approve the change-settings Grant, then call again."
  - `E-SETTINGS`: "Call settings {verb: \"describe\", key} for its type and values."
  - `E-NOT-FOUND`: "Call settings {verb: \"list\"} for the keys."

**M17. `sessions` mixes a read with actions.**
`history.ts:112-155`.
- *What goes wrong:* `list` can't be read-only, so finding a session to read costs the same approval as starting one. `send` overlaps `message` in Lead catalogs.
- *Fix:* move `list` into a read-only tool (`sessions` for listing), and give start, send and stop their own acting tool with `requestId` (H7).

**M18. `sessions` start and send results don't say what to do next.**
`control.ts:145-147`.
- *Fix:* "Session `<id>` (claude · `<model>` · `<mode>`) is starting in `<where>`. Next: read its reply with read_history {session: \"`<id>`\"} once its Turn ends." For a send, say whether the Turn started or was queued.

**M19. The `sessions` start schema exposes fields a model can't fill.**
`packages/protocol/src/sessionStart.ts:15-26` via `history.ts:115-125`.
- *What goes wrong:* the schema includes `sessionId` (server-minted), `attachments` (no tool mints attachment ids) and `serviceTier`, and `model` is an undescribed string. The model invents ids and guesses model names.
- *Fix:* override `payloadSchema` for `session.start` to omit those three fields. Describe `model`: "A model the Harness offers, as the Desktop App names it (default: the Host's default)."

**M20. `wait_for_command` throws away output it has.**
`sessions/wait.ts:86` and `:101-103`; `tools/session.ts:124-139`.
- *What goes wrong:*
  - On a timeout, commands that finished during the wait lose their exit and tail.
  - Naming a command that already finished answers "it may have finished already" with no output.
- *Fix:* on a timeout, return the finished commands with the still-running ones. For a named command that is no longer running, look it up and answer as `Finished`.

**M21. `message_user` (Navigator) has no `requestId`.**
`navigator.ts:155-160` (no `mutates: true`, unlike lines 139, 146, 153 and 166).
- *What goes wrong:* a retried decision opens a second question and notifies the user twice.
- *Fix:* `{mutates: true}`, and key the question on the call id. Drop the meaningless `Revision:` line from its text (`messageUser.ts:103-115`).

**M22. `visualize` answers with a JSON blob and a uuid.**
`visualize.ts:81-91`.
- *What goes wrong:* the result never says the user can see it, the model must copy `viz_<uuid>` into `replaces`, and a retry makes a second Visualization.
- *Fix:* "Shown to the user as \"`<title>`\". To revise it, call visualize with replaces: \"`<id>`\"." Keep the JSON on a following line, since Clients parse it (`tools/README.md:43`). Consider short per-session ids (`v1`) and a `requestId`.

**M23. `verdict` (Inspector) has no `requestId`, and a retry is told the opposite of what happened.**
`inspector.ts:24`, `:32`.
- *What goes wrong:* a retry after a timeout gets `E-INSPECTION-STALE` "This Inspection is over", though the first verdict was recorded.
- *Fix:* pass `{sessionId, ids}` to `toolFactory` and set `mutates: true`.

**M24. Six Vulnerability tools load into every session.**
`vulnerabilities.ts:607-617`.
- *Fix:* merge `vulnerabilities_import` into `sweep_start` (`{scope} | {importPath}`) and `vulnerability_update` into `vulnerability_record` (`{id, …}` updates). Six tools become four. Later, offer the Sweep tools only to sessions running a Sweep.

### Data, Traces, Profiles, Exposure, Developer Mode

**M25. Data, Trace and Profile tools load even where their service is absent.**
`tools/index.ts:231-236`.
- *What goes wrong:* about 14,900 characters of descriptions and schemas per session, where every call answers `E-NOT-READY`.
- *Fix:* omit each group while its service is absent. Consider folding `trace_errors` into `trace_stats` (`by: "fingerprint"`).

**M26. `compare` and `trace_compare` are two compare tools.**
`traces.ts:418`, `:437`.
- *What goes wrong:* for "did my change make checkout slower?", the model has to read about 970 characters to choose between them.
- *Fix:* merge `compare` into `trace_compare` as a third kind of side (`a: {turn: 11}`), or rename it `turn_compare` and open its description with "Compare this session's Turns (before and after your change)".

**M27. The `compare` result buries the regression.**
`compareFormat.ts:14-26`, `:40-44`.
- *What goes wrong:* routes come alphabetically under a generic header, the cap can cut the regressed one, and the cut notice points to `structuredContent`, which many Harnesses never show the model.
- *Fix:* sort by p95 change and lead with the verdict ("POST /checkout p95 120 ms → 840 ms (7×); 2 routes slower"). Point the cut notice at a filter.

**M28. `traces` defaults to the current Turn and says nothing when it's empty.**
`traces.ts:228-229`; default `sessions/traces.ts:78`.
- *What goes wrong:* at the start of a Turn the answer is "0 traces", and the model concludes nothing was traced.
- *Fix:* "0 in Turn 12; N in earlier Turns. Pass turn: \"all\"."

**M29. `trace_capture` can't be followed as described, and asks the model to know its Harness.**
Description `traces.ts:395`; empty result `captureFormat.ts:172`.
- *What goes wrong:*
  - The call blocks, so a model runs the action after it returns and captures nothing.
  - "Under Codex stay below 50" asks the model to know which Harness it runs in.
- *Fix:*
  - Clamp `seconds` under Codex in code and drop that clause.
  - Add "Call it in parallel with the command that triggers the action, or ask the user to act; actions after it returns are not captured."

**M30. `profile` acts without a `requestId` and hides the pid it asks for.**
`profile.ts:28-40`, `:79`, `:165`, `:202`.
- *What goes wrong:*
  - A retry runs the command or restarts the process twice.
  - `process` asks for a pid no result prints.
  - A "recording" result invites polling.
  - Four modes live in 656 characters of prose.
- *Fix:*
  - Add `requestId`.
  - Print `pid <n>` in the header.
  - Have a recording result say "Call profile {id} after the command exits".
  - Move the mode details into field descriptions (M4).

**M31. `data_sources` hides reachability.**
`dataFormat.ts:258-279`.
- *What goes wrong:* `reachable` and `error` appear only in `structuredContent`, so the model queries a source that is down. With 0 sources there's no next step.
- *Fix:* append `unreachable: <error>` to the row. With none: "Polaris looks in .env, compose and config files; the user can add a source in Data."

**M32. `describe` and `query` require `source` even with one source.**
`data.ts:18-29`, description `:220`.
- *Fix:* make `source` optional, defaulting to the only readable source. With several, refuse with `E-INPUT` listing their names.

**M33. `desktop_view` returns indented JSON cut mid-structure.**
`inspection/catalog.ts:60`, `:93`.
- *Fix:* render an outline (window, then role and visible text per control), drop whole subtrees from the end, and name what was cut.

### Remote catalog (Gateway and Host)

**M34. Remote `session` can't be marked read-only because it carries `reply`.**
`packages/protocol/src/remoteAgents.ts:364`.
- *What goes wrong:* claude.ai and ChatGPT confirm every non-read-only call, so each `wait` poll asks the user.
- *Fix:* move `reply` into `delegate` as `{session, prompt}` ("more work for a session you started"), and mark `session` `readOnlyHint: true`. The catalog stays at three tools.

**M35. Remote input errors drop the path.**
`apps/daemon/src/mcp/remote/index.ts:70-73`.
- *What goes wrong:* only the first line of the Effect message is kept. For a missing `prompt`, that's `E-INPUT: Missing key` (reproduced with `{workspace: "x"}`).
- *Fix:* use `describeInputError` from `mcp/inputIssues.ts`, as the Polaris MCP does.

**M36. The Remote `session` Next line suggests `reply` when reply is refused.**
`remote/session.ts:107-126`.
- *Fix:* pass ownership and the grant into `linesFor`. When the caller can't reply: "Only the user can give it more work; or delegate a new session."

**M37. The `delegate` timeout fix points at a session the model can't name.**
`apps/gateway/src/mcp/hostCalls.ts:40`.
- *Fix:* "For delegate, call hosts: a session it started is listed under Your sessions; if none, retry with the same requestId. For a reply, call session."

**M38. `session` without `host` hides Hosts that didn't answer.**
`apps/gateway/src/mcp/tools.ts:122-132`.
- *What goes wrong:* when the session is on an offline Host, the model gets `E-SESSION-UNKNOWN`.
- *Fix:* add "rpi did not answer (offline)" to the message, and "If it is on rpi, ask the user to wake it." to the fix.

### `polaris_simulator` and `polaris mcp-gateway`

**M39. The same 45-word sentence is in all twelve simulator descriptions.**
`harness/simulator/tools.ts:9-10` (`WATCH`), appended at lines 65, 72, 88, 95, 113, 119, 130, 136, 145, 152, 158, 164.
- *Fix:* keep it on `simulator_list` and `simulator_open`, or move it to the server's `instructions` (`http.ts:69-73` sends none).

**M40. Simulator input errors name no field.**
`tools.ts:53` ("Invalid input for X: use the fields in its input schema.").
- *Fix:* decode with issues and say the first one: "simulator_scroll: direction must be one of up, down, left, right, top, bottom."

**M41. Simulator runtime errors carry no fix.**
`session.ts:117,190,199`; `agentDevice.ts:90-96,113`.
- *Fix:* add a `Fix:` line per class. For a stale or unknown ref: "Fix: call simulator_snapshot for fresh refs, then retry."

**M42. `simulator_open` requires an `id` the server could choose.**
`tools.ts:73-76`; `session.ts:57-58`.
- *What goes wrong:* every session must call `simulator_list` first.
- *Fix:* make `id` optional, defaulting to the shown Simulator, else the only booted one. When it can't choose, put the list in the error.

**M43. A call made while another runs answers "call the same tool again", and drops a failed open.**
`session.ts:206-215` (with `stillRunning` at `:60-63`).
- *Fix:* name the tool ("Call simulator_open again to wait for it"), and put the earlier call's failure at the head of the next result.

**M44. `mcp-gateway` makes every new tool a three-call chain.**
`apps/daemon/src/cli/mcpGateway/tools.ts:16`; `describe` returns raw `JSON.stringify` (`:192`).
- *Fix:*
  - Have `search` include input schemas when it has five hits or fewer.
  - Have `call` answer an input error with the target's schema.
  - Change the description to "…then call; describe only when search showed no arguments."

## Low

**L1. `answer`.** Status shows question rows with the opaque Attempt id (`constellation/status.ts:292-295`); print the Task id: `Question base · A1 · to lead`. An accepted proposal still requires `reason` (protocol `commands.ts:101`); make it optional.

**L2. `propose`'s description omits the Task fields it requires** (`worker.ts:132-134`). Add "task is { id, title, kind: task|gate, brief, deps? }; pick an id not in status."

**L3. `request_secret` has no `requestId`** (`secret.ts:19-28`, `:77-104`). A retry can open a second private card. Key it and reuse the pending request.

**L4. Session id prefixes don't work for agent-started sessions.** `history.ts:68` requires 6 characters, and `start.ts:92` mints `session_<uuid>`, so `sessio` matches every one and answers `E-AMBIGUOUS`. Compare prefixes after `session_`/`ses_`, and say so in the description.

**L5. `docs` can't page a long page** (`packages/docs/src/tool.ts:113-117`). Accept `page#anchor`, and have the cut notice name the anchors left out. Nothing lists page slugs either (`tool.ts:13-17`): make `page: "index"` return the table of contents and mention it.

**L6. `vulnerability_update` has two ways to link a commit** (`vulnerabilitiesInput.ts:78-96`). Describe `commits` as "Related commits that are not your fix (use fix.commit for that)."

**L7. READMEs have drifted from the catalog.** `tools/README.md:5` and `mcp/README.md:11` lack `loop`. `tools/README.md:45` and `mcp/README.md:11` lack `request_secret`, `settings`, `send_request`, `vulnerabilities_import`, `exposure` and `profile`. `tools/README.md:41` lists five Vulnerability tools; the code has six. Update them to match `tools/index.ts:224-241`.

**L8. `daemon_logs` and `desktop_view` texts.**
- "No Desktop App connected" has the fix "Check the connected Desktop App or Daemon logs" (`inspection/catalog.ts:51`). Use "Ask the user to open the Polaris Desktop App on this Host, then call again."
- `logs.ts:27` cuts at 12,000 characters silently. Say "Showing the last N of M lines."
- Drop the static `Next:` line (`catalog.ts:61`).

**L9. Trace cut notices don't say which limit cut** (`traces.ts:229`, `statsFormat.ts:52`, `errorsFormat.ts:46`, `traceCompare.ts:141`). When `limit` cut the list, say "raise limit (at most 50)". When the cap cut it, say "narrow filters; the 16,000-character cap cut N rows."

**L10. Data annotations and params.**
- `describe`, `query` and `execute` reach Remote Data Sources without `openWorldHint` (`data.ts:169-172`).
- `params` exposes output-only wire tags (`Truncated`, `Bytes {preview}`; `data.ts:27,34`); give it an input-only schema.
- An expired approval reuses `E-DATA-DENIED`, with a fix about a "preview" that `query` lacks (`data.ts:97-104`).
- `E-NOT-READY`'s fix tells the agent nothing to do (`data.ts:135-139`).

**L11. Remote catalog polish.**
- "Next: apply the fix, then call again." is wrong for codes only the user can fix (`apps/gateway/src/mcp/result.ts:58`); use "tell the user; call again after they have".
- The 16k cut ends in a bare `…` (`result.ts:39-40`); name what was cut.
- The offline Host line "Turn it on…" addresses the agent (`hostsText.ts:93`); use "Ask the user to…".
- `hosts` is `openWorldHint: false` though it reaches the user's machines (`remoteAgents.ts:354`).
- The Host side prints each fix twice, as `Fix:` and `Next:` (`apps/daemon/src/mcp/remote/results.ts:40-42`).

**L12. Docs MCP Server (site).**
- A decode failure silently becomes `{}`, then `E-DOCS-INPUT` blames the wrong field (`apps/site/lib/docs-mcp/index.ts:95-100`); name the failing field.
- The shared description says "Offline" while the site fetches from GitHub with `openWorldHint: true` (`packages/docs/src/tool.ts:29`); keep "Offline" in the Daemon's copy only.

**L13. Simulator schema and annotation polish.**
- `x`/`y`, `text`, `app`, `url` and `amount` lack descriptions and bounds (`tools.ts:100-101, 121, 131, 139, 153, 159`); say points or pixels, and the 0.05–0.8 range.
- Send `destructiveHint: false` and `openWorldHint: false`, except `openWorldHint: true` on `simulator_openurl` (`http.ts:84`, `harness/claude/simulator.ts:32`).
- Drop `simulator_open`'s `platform`, which follows from the id (`tools.ts:77-79`).
- Tell `simulator_launch` apart from `simulator_open {app}` (`tools.ts:80-82`, `150-155`).

**L14. `mcp-gateway` annotations.** No tool has annotations (`tools.ts:13-55`): mark `search` and `describe` read-only, and describe `server` and `limit` (default 25).

## Reviewed with no findings

`block`, `waiting_on`, `progress`, `message` (Lead and Worker), `logbook_note`, `retarget`, `loop`, `notify`, `origins`, `sweep_start`, `vulnerability_record`, `sweep_finish`, `vulnerabilities`, `message_lead`, `escalate`, `request_handover`, `trace`, `span`, `execute`, `hosts` (input and structure), `delegate` (description, schema, `requestId`), the Daemon's `docs` search results, `simulator_list`, `simulator_screenshot`, `simulator_press`, `simulator_close`, and `mcp-gateway`'s `call` result. These are clean apart from the catalog-wide findings M1–M4. The `E-INPUT` refusals in `inputIssues.ts`, and `E-CLAIM-SHAPE`, `E-HEAD-AMBIGUOUS` and `E-HEAD-TIMEOUT`, are good models for the rest.

## Fix batches

Each batch covers one area and could be one task. Batches 1 and 2 touch `constellation/` decisions; the rest change only tool code and text. Order by value: 1, 3, 2, 4, 5, 6, 7.

1. **Worker-side Constellation tools.**
   - *Findings:* H1, H2, H5, M11, L2, M23 (`verdict`), the worker half of M7, M12.
   - *Change:* `claim` infers branch, commits and empty arrays, and takes receipts by command or item id. `ask` flattens and mints ids. `status` gets a role-aware Next line and description. `status` and `logbook_read` are capped.
   - *Files:* `mcp/tools/{worker,claimInput,inspector,index,shared,logbook}.ts`, `constellation/service.ts`.
2. **Lead-side Constellation tools (excluding `plan`).**
   - *Findings:* H3, H4, M7, M10, M13, M14, M5, L1, the `loop` entry of L7.
   - *Change:* Accept defaults `mergedHead` and `receipts`; SendBack defaults its worker; outcomes replace fixed summaries; dispatch `host` defaults to local; `set_state` states its side effects; Plain sessions list only `plan`; fix texts the model can act on.
   - *Files:* `mcp/tools/{lead,inputs,shared,index}.ts`, `constellation/{service,attempts,status}.ts`.
   - *Leave for ENG-1226 / ENG-1230:* H6, M8 and M9 (`plan`). Leave M6 to ENG-1224.
3. **Polaris MCP plumbing.**
   - *Findings:* M1, M2, M3, M4, H7, M21, L3, L7.
   - *Change:*
     - `additionalProperties: false` in emitted schemas.
     - A graph-free error result, with no generic Next line when fixes exist.
     - An `annotations` option on `define` and `sessionTool`, used by every read.
     - A `requestId` on `sessions` control, `message_user` and `request_secret`.
     - Field descriptions across the catalog.
     - README catalog lists synced.
   - Do this one before 4 and 5, which build on its options.
4. **Session and every-catalog tools.**
   - *Findings:* H8, M15, M16, M17, M18, M19, M20, M22, M24, L4, L5, L6.
   - *Change:* `settings` lines, codes and a real `describe`; `sessions` split into read and act, with results that say what's next and a slimmer start schema; `wait_for_command` keeps finished output; `visualize` gives a conversational result; the Vulnerability tools go from six to four; prefixes and docs paging.
5. **Data, Traces, Profiles, Exposure, Developer Mode.**
   - *Findings:* H10, H11, M25, M26, M27, M28, M29, M30, M31, M32, M33, L8, L9, L10.
   - *Change:* `compare` by Turn number, merged or renamed; `exposure` capped; groups omitted when their service is absent; results lead with the verdict; `trace_capture` clamped and described; `profile` keyed, with its pid; Data defaults and reachability; `desktop_view` as an outline.
6. **Remote catalog and Docs MCP Server.**
   - *Findings:* H9, M34, M35, M36, M37, M38, L11, L12.
   - *Change:* the `reply` text corrected and `reply` moved into `delegate`, so `session` is read-only; Remote input errors through `describeInputError`; Next lines and timeout and offline fixes the model can act on; the docs site names its decode failures.
   - *Files:* `apps/gateway/src/mcp/`, `packages/protocol/src/remoteAgents.ts`, `apps/daemon/src/mcp/remote/`, `apps/site/lib/docs-mcp/`, `packages/docs/src/tool.ts`.
7. **`polaris_simulator` and `polaris mcp-gateway`.**
   - *Findings:* H12, M39, M40, M41, M42, M43, M44, L13, L14.
   - *Change:* output capped; the shared sentence moved to `instructions`; errors that name the field and carry fixes; `simulator_open` picks the device; schemas, annotations and the gateway's search returning schemas.
   - *Files:* `apps/daemon/src/harness/simulator/`, `apps/daemon/src/cli/mcpGateway/`.

## Method

The skill's "Review a catalog" checklist, applied tool by tool from source, by four parallel read-only passes (Constellation tools; session and every-catalog tools; data, traces and remote; the Gateway, Docs, simulator and mcp-gateway servers). The findings were merged and deduplicated, and the High findings were checked against the code. Sizes were measured where stated: `settings list` by calling `hostSettings().list()`, and the advertised schemas by importing the tool builders. No model was run against the tools, so "what a fresh model does wrong" is reasoned from the text and schema each tool presents, not observed.
