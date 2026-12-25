# OpenCode Harness driver

Implements `HarnessDriver` (`../HarnessDriver.ts`) for OpenCode by driving the user's own `opencode` (2.4.3 or newer) through the `/api` HTTP + SSE API of `opencode serve`. Linear: ENG-1046 (the port to OpenCode 2, [ADR 0118](../../../../../docs/adr/0118-antigravity-cli-replaces-gemini-cli.md)), ENG-203 (the driver); decisions in ENG-199 (Q10, Q13–Q15) and ADR 0001.

## Design

| File | Role |
|---|---|
| `OpenCodeDriver.ts` | `makeOpenCodeDriver(options)`: the driver value, `probe` (`opencode --version` with throwaway XDG directories), `listModels` and `listCommands`. `capabilities = { steer, steerAttachments, recallSteer, liveCoAttach, switchModel, compact, constellations }`. `HarnessRegistryLive` (`../registry.ts`) imports it on the first `probe`, `listModels` or `open`, in the registry's scope; an idle Daemon never loads it. |
| `Server.ts` | The one `opencode serve` per Host: started on the first lease, shared, stopped when the last lease is released. An OpenCode 1 is stopped at once and reported as outdated. |
| `Client.ts` | HTTP (basic auth), the `/api/event` SSE stream, and WebSockets to the server. `inLocation` scopes a path to a directory. |
| `OpenCodeSession.ts` | One Agent Session = one server lease + one `/api/event` stream + one OpenCode session. Commands: `sendTurn`, `steer`, `interrupt`, `respond`, `setPermissionMode`, `terminalCommand`. |
| `translate.ts` | `/api/event` payloads → `HarnessEvent`s, and the state that needs: the Turn in flight, the tool calls still running and the open approvals. |
| `subagents.ts` | Child sessions as Subagents: who they belong to, their reports, the background tasks. |
| `context.ts` | How full the context window is (`ContextUsed`), and compactions. |
| `tools.ts`, `clientMcp.ts` | The Daemon's tools in a session: MCP servers the Daemon hosts over client-MCP WebSockets. See Daemon tools. |
| `limits.ts` | Reads OpenCode's allowance into Plan Limits (`../limits/opencode.ts` maps it). |
| `models.ts` | `GET /api/model` for a directory, asked again while its catalogue loads. |
| `mapping.ts` | Pure translations: permission rulesets, Model ids, tool calls → `TurnItem`s, approvals, forms, prompts. |
| `readOnly.ts` | `sessionPermissions`: the one place a session's directory, ruleset and agent are decided. A read-only session (the Reviewer) is refused. |
| `commands.ts` | OpenCode's commands and Skills, and the Turn that names one. |
| `protocol.ts` | Effect Schemas for the fields the driver reads, each checked at compile time against the generated type. |
| `generated/` | Types generated from the server's `/openapi.json` by `generate.ts`, trimmed to what the driver uses. Generated from **opencode 2.4.3** (`generated/version.ts`). |
| `testing/` | `FakeServer.ts` (real HTTP, SSE and WebSockets on loopback, scripted) and `events.ts` (event builders, fixture reader). |
| `fixtures/` | `/api/event` recordings from a real opencode 2.4.3 on its free tier, paths scrubbed. |

### One server per Host

`Server.ts` runs `opencode serve --hostname 127.0.0.1 --port 0` with `OPENCODE_SERVER_PASSWORD` set to 32 random bytes, generated per start. It reads the URL from the server's stdout (`server listening on http://127.0.0.1:<port>`), then asks `GET /api/info`, which only OpenCode 2 serves: a server that doesn't answer it is stopped, and the lease fails with "This OpenCode is older than 2.4.3, the oldest Polaris works with. Update OpenCode (`opencode upgrade`)." stderr goes to `~/.polaris/logs/opencode-server.log`.

- **Lifecycle** (ENG-199 Q13): each open session holds a lease, and so does a Model or command listing while it runs. The first lease starts the server, and the last release stops it (SIGTERM, then SIGKILL after 5 s). So the server runs exactly while some OpenCode session is open, i.e. not Dormant, and an idle Daemon runs no OpenCode at all. Closing the registry's scope stops it too.
- **Unlike Codex's app-server, it is the Daemon's child** and doesn't outlive it. A Daemon restart ends a co-attached TUI (it loses its server), and sessions resume by cursor as after any reconnect.
- **Crash recovery**: each start writes `~/.polaris/opencode-server.json` (`{ pid, url }`). The next start stops a recorded server whose command line still names `opencode` and `serve` (pids get reused), so a Daemon that crashed doesn't leak one.
- **Password**: `~/.polaris/opencode-server.password`, mode 0600, removed on stop. It is Polaris's own loopback secret, not a provider credential, and exists so the TUI can read it without the password ever appearing in an argv (`ps`).
- **Workspaces**: a request names its directory itself, as `location[directory]` in its query (or `location` in the body that creates a session), so one server serves every Workspace. OpenCode loads a directory on first use, and its first listings are empty or partial while it does: `models.ts` asks again for up to 5 s. `listModels` uses an empty directory, `~/.polaris/opencode`, so it never loads the user's home.
- **One event stream for the whole server.** `GET /api/event` carries every directory's and session's events. Each session opens its own stream and drops, before parsing, every event whose text doesn't name its OpenCode session or one of its Subagents'.
- A server that dies is noticed (`proc.exited`); open sessions get `Exited { error }` when their stream ends, and the next lease starts a new server.

### Turns

OpenCode has no Turn id. A Turn is one run of the session's agent: from `session.execution.started` to the `succeeded`, `failed` or `interrupted` that ends it.

- `sendTurn`: `POST /api/session/{id}/prompt` with `{ id, text, files? }`. It answers at once with the queued inbox item. `id` is a `msg_…` id the driver makes, so the message's `session.inbox.enqueued` event is known to be Polaris's own. `files` holds one entry per image attachment (`file://` URI of the staged Host path; other attachments are listed by path in the text) and one per composer mention (`@path` or `@"path"` naming a file or folder inside the session's directory, with `mention` pointing at its span in the text). Fails while a Turn is in flight.
- **Model**: a prompt carries none. The session's Model is set when it is created; a Turn on another Model or effort first sends `POST /api/session/{id}/model`, which applies from the next model call. `switchModel` is true.
- **Polaris's instructions**: a prompt carries no system text either. When the session opens, the driver keeps them on it with `PUT /api/experimental/session/{id}/instructions/entries/polaris`; OpenCode gives the model the entry on every step.
- `steer`: another prompt with `delivery: "steer"` while a Turn is in flight. OpenCode takes it into the running execution, so there is still one end. The steer waits in the session's inbox under an id the driver made; the driver records it in the Turn as a `UserMessage` item once `session.inbox.delivered` names it. If OpenCode never does, it shows when the Turn ends, stamped with the time it was sent so the reply that followed doesn't sort before it. Fails when no Turn is in flight.
- `recallSteer` (`capabilities.recallSteer`, ENG-1135): `DELETE /api/session/{id}/inbox/{inboxID}` for a steer not yet delivered. OpenCode answers 204 whether or not it cancelled anything, so the driver hears the outcome from its events (`steers.ts`): `session.inbox.cancelled` is withdrawn (the steer never shows), `session.inbox.delivered` is taken in. No word within 2 s fails the recall, which the Engine reports as taken in. The route and both events are in 2.4.3's OpenAPI document; the cancel has not been run against a real model Turn, and how it races the agent taking the item is not verified upstream.
- `interrupt`: `POST /api/session/{id}/interrupt`, or nothing when idle. The running tool fails, and the Turn ends `interrupted`. OpenCode sends **no** `permission.replied` for a request left open, so when any execution ends the driver withdraws that session's open approvals itself.
- `session.execution.failed` completes an `Error` item and the Turn ends `failed` with that message (e.g. "Model unavailable: opencode/no-such-model").
- **Turns from the TUI**: a user message enqueued while no Turn is in flight, then `execution.started`, is a Turn Polaris didn't send: the driver mints a `TurnId` and emits `TurnStarted` with the message's text. A message the TUI enqueues during a Turn becomes a `UserMessage` item of it.

### Event mapping

| `/api/event` | HarnessEvent |
|---|---|
| (session created or resumed) | `CursorAssigned { cursor: sessionID }` |
| `session.inbox.enqueued` (user, not ours) + `session.execution.started` | `TurnStarted { prompt }` |
| `session.inbox.enqueued` (synthetic, `metadata.source: "subagent"`) + `session.execution.started` | `TurnStarted { prompt: null, trigger: BackgroundTasksReported }` |
| `session.text.delta` / `session.reasoning.delta` | `ItemDelta { field: "text" }`, item id `<assistantMessageID>:text\|reasoning:<ordinal>` |
| `session.text.ended` / `session.reasoning.ended` | `ItemCompleted` AssistantMessage / Reasoning (empty text skipped; reasoning timed by the events' `created`) |
| `session.tool.input.started` + `session.tool.called` | `ItemUpdated`: `shell` → CommandExecution, `edit`/`write` → FileChange, anything else → ToolCall |
| `session.tool.success` / `session.tool.failed` | `ItemCompleted`, same mapping: a command's output and `metadata.exit`, a file change's `metadata.files`; `permission.rejected` is `declined`, any other failure `failed` |
| `todowrite` (`todos.ts`; experimental in 2.x, on with `OPENCODE_FLAGS=todo`) | no tool row: `ItemUpdated` with the Turn's (or Subagent's) `Plan` (`plan:<turn or subagent>`), cancelled todos left out; completed with its last state when the Turn or Subagent ends |
| `session.execution.failed` | `ItemCompleted` Error, then `TurnEnded { status: "failed" }` |
| `session.execution.succeeded` / `.interrupted` | `TurnEnded` |
| `session.step.ended` | `ContextUsed { usedTokens, windowTokens }` |
| `session.compaction.started` / `.ended` | `ContextUsed { compacted }` |
| `session.renamed` | `TitleSuggested` (the session's own title only) |
| `session.created` with a known `parentID` | `SubagentStarted`, `BackgroundTasksChanged` |
| a child session's `execution.*` end | `SubagentEnded`, `BackgroundTasksChanged` |
| `permission.asked` / `form.created` | `ApprovalRequested` |
| `permission.replied` / `form.replied` / `form.cancelled` for a request Polaris didn't answer | `ApprovalWithdrawn` |
| stream ends | `Exited { error }`; closing the session gives `Exited { error: null }` |

MCP tools aren't separate tool calls: OpenCode's model calls them from code it runs with its `execute` tool (`tools.<server>.<tool>(…)`), so they show as an `execute` ToolCall with that code as its input. OpenCode 2 has no todo tool, so the driver makes no Plan items. Cost is left to the Usage index (ENG-205).

### Subagents

OpenCode's `subagent` tool starts a child session and returns at once: the child works in the background, and the parent's run usually ends before it does (`fixtures/subagent.jsonl`).

- `session.created` whose `parentID` is the session's (or a Subagent's) is a Subagent: `SubagentStarted { background: true }`, with the `subagent` tool call that asked for it as `parentItemId` and the title, agent and Model OpenCode gives it. Its events arrive under its own session id and are emitted with `subagentId`, on the Turn that started it.
- When the child's execution ends: `SubagentEnded`, with the child's last reply as its report.
- OpenCode then writes the result into the parent's inbox as a synthetic message and runs the parent again. That run is a Turn of its own, announced with `trigger: BackgroundTasksReported`.
- A Subagent's permission request or question is an approval that names it (`subagentId`), and is answered on the child's session.
- Children inherit the parent's ruleset, so they see the same Daemon tools.

### Context usage and compaction

- **Used**: each `session.step.ended`'s `input + output + reasoning + cache.read + cache.write`, the tokens that model call carried.
- **Window**: the Model's `limit.context` from `GET /api/model`, read when the session opens and again when a step's Model has none yet. The Model is the one `session.step.started` names.
- **Compaction**: `session.compaction.started { reason }` then `session.compaction.ended { reason, tokens? }`. The driver reports `ContextUsed` with `compacted { trigger, beforeTokens, afterTokens }`, where `after` is the summary's output tokens when the provider counted them, else null until the next model call says what the window holds.
- **`/compact`**: a Turn whose prompt is `/compact` goes to `POST /api/session/{id}/compact`; OpenCode picks the Model. A refusal fails the send. `/compact` is listed first in `listCommands` (`run: "harness"`), so idle compaction (ENG-562) covers OpenCode.

### Approvals

| OpenCode | ApprovalKind | `respond` sends |
|---|---|---|
| `permission.asked`, `shell` | `command` (the command from the call's input; the detail notes the background, another `workdir` and any unknown field) | Allow → `once` (`always` if `remember`); Deny → `reject` (with the reason as `message`); Answer → `reject` with the text as `message`, which OpenCode hands the model as guidance |
| `permission.asked`, `edit` | `file-change` (detail: the patches in `metadata.files`) | same |
| `permission.asked`, anything else (`external_directory`, `webfetch`, an MCP tool as `<server>_<tool>`, …) | `tool` | same |
| `form.created` (the `question` tool) | `question`: one question per field, a `multiselect` field multi-select; the first field in the title, later ones in the detail | Answer → each field's own answer (option labels become their values; a multiselect's answer is a list), else the text; Allow → each field's first option; Deny → cancel |

Replies go to `POST /api/session/{sid}/permission/{id}/reply { decision, message? }`, `POST /api/session/{sid}/form/{id}/reply { answer }` and `DELETE /api/session/{sid}/form/{id}`, where `sid` is the session that asked.

### Permission modes

A session carries a ruleset of `{ action, resource, effect }` rules (`POST /api/session { permissions }`; `PATCH /api/session/{id}` **replaces** it, for `setPermissionMode` and on resume). OpenCode applies the last matching rule, and the session's rules sit on top of its agent's, so each ruleset starts with a `*` rule that overrides those.

| Polaris | Ruleset | Agent |
|---|---|---|
| plan | `*` ask; `read`, `glob`, `grep`, `question` allow | `plan` |
| supervised | the same | `build` |
| auto-edits | supervised, plus `edit` allow (`write` asks as `edit`) | `build` |
| auto | `*` allow; `external_directory` ask. OpenCode has no approval reviewer, so `auto` works freely inside the Workspace and asks to leave it. | `build` |
| full-access | `*` allow | `build` |

The agent is set when the session is created and switched with `POST /api/session/{id}/agent` when the mode enters or leaves plan. The rules of Daemon tools follow the mode's (below).

### A read-only session is refused

`readOnly.ts` fails a read-only `open` with "OpenCode can't keep the reviewer to its checkout yet. Choose Claude Code or Codex as the reviewer." ([ADR 0055](../../../../../docs/adr/0055-the-reviewer-reads-only-its-checkout.md)). OpenCode has no OS sandbox, and on 2.4.3 its ruleset can't be the boundary. Measured under a ruleset that denied everything but `read`, `glob` and `grep`:

- `grep` and `glob` are checked by their pattern, never the `path` they search. With `etclink -> /etc` in the checkout, `grep pattern "localhost" path "etclink"` returned 56 matches from `/etc`; searching `.git` read the hidden directory.
- `read` is checked by the path relative to the session's directory, so a deny of the absolute `…/.git/*` never matched: `read .git/config`, `read gitlink/config` and `read etclink/hosts` all succeeded.
- `external_directory` compares paths lexically, so a symlink inside the checkout passes it.

Allowing it again needs OS-level confinement (a per-session `opencode serve` under `sandbox-exec` or bubblewrap, like Codex's sandbox), and `grep path=etclink` must then fail.

### Daemon tools

A session that isn't read-only gets the Daemon's own tools: its Constellation attachments (`polaris`, `polaris_1`, …), the Browser (`polaris_browser`), the Simulator (`polaris_simulator`) and computer use (`polaris_desktop`). `capabilities.constellations` is true.

**How.** OpenCode 2 lets a client host an MCP server over a WebSocket: `GET /api/experimental/client-mcp?name=<server>&location[directory]=<dir>`, one JSON-RPC message per text frame, OpenCode the client. The Daemon opens one socket per server and answers `initialize`, `tools/list` and `tools/call` in-process (`clientMcp.ts`); the Browser socket serves `search`, `describe` and single-action `call` over a lazy stdio backend. The socket is authenticated by the server's basic-auth header. **No token reaches OpenCode**: nothing goes on its argv, in its environment, in its config or in a URL.

**Isolation** (the spike, on 2.4.3). A hosted server belongs to a *directory*, not a session: another session in the same directory saw and called it; a session in another directory did not. So:

1. Each server is named for its session: `polaris_<suffix>`, `polaris_browser_<suffix>`, …, where the suffix is the first 12 letters and digits of the Polaris session id. A second socket with a name already taken is accepted and its behaviour undefined, so names never repeat.
2. Every session's ruleset ends with `polaris_* deny`, then allows its own servers (`<name>_*`). An MCP tool's permission action is `<server>_<tool>`, and OpenCode drops a denied tool from the model's catalogue: a session can neither see nor call another's.
3. Every `tools/call` carries the calling OpenCode session's id in `_meta["ai.opencode/sessionID"]`. The Daemon refuses a call whose caller isn't the session or one of its Subagents, whatever the ruleset says. This also covers a session the user starts in OpenCode's own TUI in that directory, which has no such rules: it can list the tools but not call them.

Constellation attachments and computer use are allowed outright (Polaris's own approvals gate each app, ADR 0107). Browser discovery is allowed. A Browser `call` is matched to the session’s tool input through `permission.asked.source.id`. Remember applies to that exact inner tool in memory; OpenCode only gets a one-time reply. Browser actions and the Simulator ask where the mode asks about tools (plan, supervised, auto-edits) and are allowed in auto and full access.

Because the names differ from the ones Polaris's instructions use (`mcp__polaris__claim`), the session's instruction entry ends with a line that maps them.

One shared server, so no process per session and nothing new that wakes an idle Daemon.

### Plan Limits

`limits.ts` reads `GET /api/experimental/usage/limits` when a session opens and after a Turn when the last reading is five minutes old; no timer. The server answers from its own sign-in (`data: null` when the user isn't signed in to OpenCode's console). An OpenCode Go allowance's `rolling`, `weekly` and `monthly` meters become `five-hour`, `weekly` and `monthly` Plan Limits (`../limits/opencode.ts`); budgets are spend, not windows, and aren't reported.

### Models

`listModels` reads `GET /api/model`, `GET /api/provider` (for the providers' names) and `GET /api/model/default`. Each Model's id is `provider/model` (split at the first `/`, so OpenRouter ids like `openrouter/anthropic/claude-…` work). Its efforts are its `variants`' ids in OpenCode's order, `defaultEffort` is null (no variant), and deprecated or disabled Models are left out. **A Model's and a provider's `settings`, `headers` and `body` (which can hold API keys) are never decoded** (ADR 0001).

### Commands and Skills (`commands.ts`)

`listCommands(cwd)` leases the server (starting it if no session holds it) and reads `GET /api/command` and `GET /api/skill` for `cwd`. A Skill is listed by its id (its name is a title); a command hides a Skill of its name. Every one runs as `text`:

- a Turn whose prompt starts with `/<name>` naming a command goes to `POST /api/session/{id}/command { name, text }`, which expands the template as OpenCode's TUI does and answers at once;
- one naming a Skill is a prompt with `skills: [{ id }]` and the rest as its text.

Attachments aren't sent with a command. Of the TUI's own commands only `/compact` is offered. On a server that has just started, a directory's first listing can miss commands still loading.

### In Terminal: live co-attach

`terminalCommand` is `/bin/sh -c 'OPENCODE_PASSWORD="$(cat "$1")" exec "$2" --server "$3" --session "$4" "$5"' opencode-attach <password file> <opencode> <url> <session> <cwd>`: the TUI connects to the same server and session while Polaris stays attached, like Codex.

Verified with opencode 2.4.3 (`scripts/e2e-opencode-tui.ts`, gated by `POLARIS_E2E_OPENCODE_TUI=1`, on the free tier with throwaway XDG directories): a supervised session takes a Turn from Polaris; the TUI started with `terminalCommand` in a PTY shows its reply; a Turn typed in the TUI reaches Polaris as `TurnStarted` with its prompt; its shell approval shows in both; answering it from Polaris runs the command, the Turn ends `completed` with one `ApprovalRequested` and no withdrawal; closing the session stops the server.

### Resume and fork

- **Resume** (`resumeCursor`): `GET /api/session/{id}` (a missing session fails the open), `PATCH` the ruleset and set the agent for the current mode, then catch up: if `GET /api/session/active` lists the session (a Turn running in the TUI), the driver adopts it as a foreign Turn, and the session's pending permissions and forms are reopened.
- **Fork** is the engine's (`ForkSession`, ADR 0005): the Fork gets a fresh OpenCode session in its own Worktree, primed with the engine's fork preamble. The driver never calls OpenCode's `fork`.
- **Undo** is Polaris checkpoints only; the driver never calls OpenCode's `revert` (ENG-199 Q14).

## Versions

The catalogue's `testedVersion` and `minVersion` for OpenCode are **2.4.3**, the version `generated/` and `fixtures/` came from and the e2e ran on. The driver speaks OpenCode 2's `/api` only (ADR 0118): the availability probe reports an OpenCode 1 as `outdated`, and the server refuses one that slips past it.

OpenCode ships often, and the client-MCP, instruction and usage-limit routes are marked experimental. `protocol.ts` fails `bun run typecheck` when a regenerated type drifts from what the driver reads, and decoding is lenient (unknown fields and events are ignored).

## Regenerating the types

```sh
bun apps/daemon/src/harness/opencode/generate.ts                      # uses `opencode` on PATH
bun apps/daemon/src/harness/opencode/generate.ts --opencode /path/to/opencode
bun apps/daemon/src/harness/opencode/generate.ts --doc openapi.json   # from a saved /openapi.json
bun run typecheck                                                      # fails where protocol.ts drifted
```

It starts `opencode serve` with throwaway XDG directories (no config, no credentials), fetches `/openapi.json`, and converts the closure of `ROOTS`, `BODIES` and `RESPONSES` to TypeScript. To use a new payload, add its schema name to `ROOTS` and a schema plus a `conforms<…>` line in `protocol.ts`.

## Tests

- `mapping.test.ts`: the pure rules, including OpenCode's last-rule-wins evaluation of each mode, forms and their replies, prompts.
- `OpenCodeDriver.test.ts`: the session against `FakeServer`. Real 2.4.3 recordings replayed: a Turn with a command and an edit approval (`approval-turn.jsonl`), an interrupt, questions, a provider error. Also a TUI-typed Turn, steer, an approval left open at the end of a Turn, one answered in the terminal, resume into a running Turn, other sessions' events on the shared stream, permission modes, Model switching, a dropped server, a missing session, `listModels` (settings never read) and a side-effect-free `probe`.
- `subagents.test.ts`: a background Subagent replayed from `subagent.jsonl`, and a Subagent's approvals.
- `tools.test.ts`: the hosted servers through the fake's WebSocket: names, listing, a call refused for any caller but the session and its Subagents, the ruleset each mode gives, cancellation, the stdio relay.
- `compaction.test.ts`, `commands.test.ts`, `limits.test.ts`, `readOnly.test.ts` (the refusal, with the measurements behind it), `Client.test.ts`.
- `Server.test.ts`: the real lifecycle against a fake `opencode` executable: lazy start, sharing, stop on last release and on scope close, auth, the password file's mode, a stale server stopped after a crash, restart after the server dies, start failures, and an OpenCode 1 refused as outdated.
- `e2e.slow.test.ts`: real Turns on the free tier (`opencode/big-pickle`) with throwaway XDG directories, so no credentials: an approved command, a Polaris tool called through the WebSocket, a second session in the same directory that can't reach it, and the read-only refusal. It runs when an `opencode` 2.4.3 or newer is found, and is skipped otherwise or with `POLARIS_E2E_OPENCODE=0`. `POLARIS_OPENCODE` picks the binary, `POLARIS_E2E_OPENCODE_MODEL` the Model. Before naming its tests it sends one small Turn: when the free tier answers "Free usage limit reached", the real-Turn test is skipped under the name "skipped: OpenCode free tier exhausted. …", never passed.

## Known gaps / TODO

- **The Reviewer** can't run on OpenCode until it is confined at the OS level (above).
- **Inspector** (`capabilities.inspector`): not offered; it needs a read-only session.
- **Plan items**: OpenCode 2 has no todo tool to read a plan from.
- **Long tool calls**: OpenCode's own limit on an MCP call wasn't measured; a Secret Request or a computer-use approval can wait far longer than a tool usually runs.
- **Plan Limits** were mapped from the 2.4.3 schema; no signed-in OpenCode Go account was at hand to read real values, and the rolling window is taken to be five hours.
- **Image attachments** are sent as `file://` URIs; not checked against a Model that reads images.
- **Throwaway XDG directories** don't fully isolate OpenCode 2 (local Models still show in a listing); the probe and the tests write nothing outside them.
- **Usage**: per-message cost and tokens are not reported by this driver; ENG-205's Usage index reads them.
- **Bench**: no `opencode` scenario in `packages/bench` yet.
- **Nightly contract test** against the latest OpenCode release: not set up.
- **PATH under launchd**: set `POLARIS_OPENCODE` if the Daemon can't find `opencode`.
