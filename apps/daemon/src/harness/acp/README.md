# ACP Harness driver

One `HarnessDriver` (`../HarnessDriver.ts`) for every curated Harness that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP v1, stable methods only), driving the user's own, unmodified binary as an ACP agent on stdio. Linear: ENG-208; decisions in ENG-199; research in `docs/research/multi-model-harnesses.md`.

Catalogue Harnesses on this driver: **Antigravity CLI** (`agy acp`, ADR 0118), **GitHub Copilot CLI** (`copilot --acp`), **Cursor CLI** (`cursor-agent acp`), **fx** (`fx acp`) and **Muse Code** (`muse acp`, ENG-1398).

## Files

| File | Role |
|---|---|
| `harnesses.ts` | Host-side data per Harness: binary, `POLARIS_<KIND>` override, ACP argv, config directory, scratch-home variable, TUI resume argv, hidden commands, pre-approved tool calls; and the permission mode → session mode ids. Plain data: the availability probe and the registry read it without loading the driver. |
| `AcpDriver.ts` | `makeAcpDriver`: shared and dedicated process acquisition, `probe`, `listModels`, `open`. Loaded by `../registry.ts` on first use (ENG-196). |
| `AgentConnection.ts` | Spawns the agent, speaks newline-delimited JSON-RPC 2.0, sends `initialize`, and routes `session/update` and `session/request_permission` to the session they name. |
| `AcpSession.ts` | One Agent Session = one ACP session: start/resume, Turns, approvals, interrupt, settings. |
| `constellation.ts` | The Constellation tools: each attachment's loopback MCP as a stdio bridge entry in `mcpServers`, and the instructions for the first Turn's context block. |
| `toolServers.ts` | The Daemon's other MCP servers for a session: `polaris_browser`, `polaris_simulator`, `polaris_desktop`. |
| `bridgeFiles.ts` | The private file behind each bridge or gateway entry, and the entry itself (`polaris mcp-bridge <file>`, `polaris mcp-gateway <file>`). The relay is `../../cli/mcpBridge.ts`, the gateway `../../cli/mcpGateway/`. |
| `mcpServers.ts` | A session's `mcpServers`: one entry per server, or one gateway entry for a Harness with `toolGateway`. |
| `prompt.ts` | A Turn's prompt as content blocks: text, images inline when the agent takes them, other attachments as links. |
| `fxPromptRetry.ts`, `fxProviderJournal.ts` | Recover an fx `ModelError` only when this prompt appended a bare `provider_error` model call. |
| `elicitation.ts` | A form the agent asks the user to fill in (`elicitation/create`) as a question, and the decision as its content. |
| `museMcp.ts`, `museTrust.ts`, `museGuard.ts` | Muse Code's tool servers as launch arguments, the folder trust it needs, and the watch on the folder while it opens a session (ADR 0155). |
| `translate.ts` | `session/update` → `HarnessEvent`s. |
| `fxCommandResult.ts` | fx's native shell completion metadata, including a background command's result on `shell interact`. |
| `agyMcp.ts`, `agyItems.ts` | Antigravity CLI's MCP calls: the server, tool and inner Polaris calls behind `call_mcp_tool`, which of them are pre-approved, and the items they show as. |
| `fxDiagnostics.ts` | fx's notices about its skills and context, which arrive as reply text. |
| `permissions.ts` | Which requests Polaris answers itself by permission mode, how a request reads as an approval, which option a decision picks. |
| `models.ts` | Models and effort from session config options. |
| `protocol.ts` | Effect Schemas for the fields the driver reads, each checked at compile time against `@agentclientprotocol/sdk`'s types (a type-only dev dependency: nothing from it loads at runtime). |
| `testing/` | `fakeAgent.ts`, a scriptable ACP agent run as a real process, and test helpers. |

When fx reports `ModelError` after a bare provider error, the Daemon reads only the bounded,
read-only journal tail appended by that prompt. It continues the same ACP session after 15 s and
then 60 s, with the original request for reference, and records each retry on the same Turn. An
Interrupt or Stop cancels the backoff; a declined permission prevents further retries. A Worker
retry also requires its original Attempt and MCP binding to remain live. Review Stop or binding
revocation cancels the wait without sending a new prompt.

fx sends a background command's original command and exit code on the final `shell interact`
update. The launch does not identify the shell process on ACP, and each update exposes only a
slice of the output. The final update's `command_result.output_file` identifies the run's full
replay in the active fx session's blob directory. The Daemon reads that bounded, content-addressed
file, checks its frame lengths and byte counts, and records the combined output on the completion
item. A missing, truncated, malformed, or larger-than-1-MiB replay makes the run unverifiable;
lookup by command will not fall back to an older run. Launch and unfinished waits (completed,
with no `command_result`) do not count as completions. A failed call, or a `command_result` that
doesn't decode, does: it has no exit code, so it hides an older pass (V-91). See ADR 0011 for the replay's path and content checks. fx's ACP history replay
omits `command_result`, so the Daemon cannot backfill earlier items.

`fx-interleaved-receipts.json` contains redacted live frames and the original replay blobs for two
interleaved processes, each with launch, wait and completion output. `fx-command-receipts.jsonl`
includes another live capture; the C, S1R-1 and A46 cases reconstruct the ACP envelope and
portable excerpts from their original output recorded in `~/.fx/sessions`.

## Process model

By default, one agent process per Harness per Host serves all of its Agent Sessions (ACP multiplexes sessions by id). It starts with the first `open` and stops when the last session's scope closes. A crash sends `Exited { error }` (with the last lines of stderr) to every session on that process. The next `open` starts a new one.

With `processPerSession`, each Agent Session owns a process from open to close, and a crash affects only that session. The driver's `sessionArgs` callback supplies additional argv after `acpArgs` using the session's permission mode and Model. Model listing starts a separate short-lived process with just `acpArgs`. The driver looks up the binary on every process start.

Dedicated process teardown runs on close, an unconfirmed Stop that forces the process to close, crash, and replacement (including after a permission mode downgrade). During Daemon shutdown, Polaris signals its dedicated processes first, then closes their scopes in parallel.

- On Windows, the agent waits behind a startup gate until its supervisor has an owned, kill-on-close Job Object that allows no breakaway. Closing the job retires the tools even if the agent has already crashed. A replacement requires confirmation that the job is empty. See ADR 0061 for the existing Job Object primitives.
- On Linux, one supervisor per dedicated process adopts that process's orphaned tools, even after they leave the original process group. It signals by pidfd (Linux 5.3 or newer; a Host without usable pidfds refuses the dedicated launch) so PID reuse cannot redirect a signal. Only that supervisor reaps orphans; it does not change how the Daemon adopts children.
- On macOS, the agent leads a process group. Polaris captures live ancestry at ACP boundaries and checks fork/exit events during a Turn. At teardown it also matches a random per-agent environment marker in same-user processes, so an ordinary reparented tool is still found. The scan does not log or store process arguments or environment. A tool that clears the inherited marker and reparents before Polaris observes it may still outlive this cleanup; this is not a sandbox.

On POSIX, captured identities are checked before signalling, and a short SIGTERM grace precedes SIGKILL. The replacement waits for the old process and the tracked descendants to stop.

`initialize` offers the agent no file system and no terminal (`fs` and `terminal` false): the Harness uses its own tools, and Polaris sees them as tool calls. It offers form elicitation (`elicitation: { form: {} }`), not URL mode. Polaris never calls `authenticate` or `logout` (ADR 0001).

## Sessions

- **Start**: `session/new { cwd, mcpServers }`. An agent that answers `-32000` (auth required) isn't signed in: `open` fails with "\<Harness\> isn't signed in on this host." plus the catalogue's sign-in line. The session id is the cursor (`CursorAssigned`).
- **Resume**: `session/resume` when the agent declares `sessionCapabilities.resume`, else `session/load` (declared by `loadSession`), whose history replay is dropped: the engine already has it. An agent that declares neither starts a new session, with a new cursor.
- **Polaris tools**: see "MCP servers" below. The first Turn after start or resume carries the Polaris context block (`polarisInstructions`), with each attachment's instructions.
- **Shared Memory**: use `recall` when available. fx 0.0.18 joins both text and embedded resources into the authored prompt, so Polaris does not automatically send a startup brief over ACP.
- **Close**: `session/close` when declared. The process stops when its last session closes.

## MCP servers

The Daemon builds **stdio** entries under the names Claude Code and Codex use. Most Harnesses receive them in the `mcpServers` of `session/new`, `session/resume` and `session/load`. Muse Code receives them at process startup instead. The driver does not use ACP HTTP or SSE transports.

| Name | Entry | When |
|---|---|---|
| `polaris`, `polaris_<n>` | bridge to the attachment's loopback MCP (`mcp/http.ts`) | one per Constellation attachment: a worker, a Lead, a plain session's bootstrap |
| `polaris_browser` | Browser-only `polaris mcp-gateway` over the session’s stdio backend (`../browser/`) | the relay and the binary are there |
| `polaris_simulator` | bridge to the session's Simulator URL | the Host can run Simulators |
| `polaris_desktop` | bridge to the session's computer use URL | the Host has a desktop: every tool when Ready, `request_computer_use` when Off or NeedsSetup |

That is Cursor CLI, Copilot and fx; Antigravity CLI gets them all behind one gateway entry (below); Muse Code gets them at launch (see its section). A read-only session gets none (the driver refuses to open one anyway). A missing Browser, Simulator or desktop server leaves its entry out; a Constellation attachment whose entry can't be written fails the open, since a worker without its tools can't claim.

**fx workers.** The driver sends `_meta.fx.profileMcpServers: true` on new, resume and load for an fx session with a Worker attachment. [fx ACP](https://fx.sh/docs/using-fx/acp#mcp-servers) otherwise omits the user's profile servers even when `fx mcp list` shows them signed in. fx reads its own profile and saved sign-ins; Polaris reads neither, adds no credentials or environment variables, and still passes its own stdio entries in `mcpServers`. **In auto or full access, the worker can call these servers with the user's access and Polaris does not ask first**: in auto fx decides, in full access nothing does. Only supervised sends the calls fx's rules don't settle to Polaris. This is accepted (ADR 0156).

**The bridge.** The Daemon's servers are loopback HTTP whose URL path is the session's token. `polaris mcp-bridge <file>` (`cli/mcpBridge.ts`) is a stdio MCP server that posts each JSON-RPC line to the URL in `<file>` and writes the answer back; requests run side by side, `notifications/cancelled` is forwarded and then aborts the request in flight, and a Daemon that is gone or a revoked token answers the request with a JSON-RPC error. It refuses a URL that isn't `http://127.0.0.1`.

**No token on argv or in env.** The entry is `{ name, command: <polaris>, args: ["mcp-bridge", <file>], env: [] }`: `ps` and the agent's commands see a path. The file is `~/.polaris/mcp-bridge/<kind>/<session>.<name>.<nonce>.json` (`{"url": …}`), user-only like the Browser's config: mode 0600 in a 0700 directory, `writePrivateFile`'s DACL on Windows. Each open writes its own file and its scope's close removes it, so a Harness replacement can't lose a fresh one; the driver's first write removes what an earlier Daemon left.

**Browser gateway.** Cursor CLI, Copilot, fx and Muse Code get `search`, `describe` and `call` under `polaris_browser`. Only one entry in `calls` is accepted, so a permission request covers one action. Cursor CLI, fx and Muse Code allow discovery on recognized injected servers. Remembering a Browser action stores the exact inner name for this session and answers the Harness once, never always. An unverified identity cannot reuse that decision. Copilot has no verified pre-approvals. Its gateway request was never measured, so with the Browser injected any Copilot request that is neither a shell command nor a file tool naming its files is treated as a gateway call: it is asked, and answered once only (V-491). For Cursor CLI, fx and Muse Code the same holds for a request that is none of these: a shell command; a file, search or fetch tool whose input names its path, pattern or URL; a tool of another MCP server, named as that Harness names one.

**The gateway (Antigravity CLI).** `agy acp` 1.5.21 treats session-injected servers as eager and drops tool declarations past a ~13 KB budget, smallest kept: of Polaris's ~94 tools only those under ~600 B reached the model (none of `polaris_browser`; not `status`, `plan`, `visualize`). agy caches what it found under `~/.gemini/antigravity-cli/mcp/<server>/<tool>.json`. So an `AcpHarness` with `toolGateway` (`ANTIGRAVITY`) gets one entry, `polaris`, running `polaris mcp-gateway <file>` (`cli/mcpGateway/`), whose three tools (1.1 KB declared) reach every server above:

- `search { query, server?, limit? }`: matching tools as `server.tool` with one line each, and each backend that couldn't start with its reason.
- `describe { tools }`: each tool's full description and input schema.
- `call { calls: [{ tool, arguments }] }`: run side by side, answered in order, each with its own error; content (images too) passes through. `isError` only when every call failed.

`describe` and `call` also take Claude Code's `mcp__<server>__<tool>` names (`mcp__polaris_1__claim`), which the context block uses; the block ends by saying to pass them to `call` (`gatewayNamesNote`). The file is the bridge file's sibling, under the same rules: `{"backends": [{name, url} | {name, command, args, env}]}`, URLs only `http://127.0.0.1`, agent-browser's command and env (`AGENT_BROWSER_CONFIG`, which names its config file) as `toolServers.ts` builds them. The gateway connects to a backend on first use and keeps its `tools/list`; a backend that fails to start or stops is reported and tried again on a later use (after 15 s), never failing the session. A Constellation attachment whose file can't be written still fails the open. `notifications/cancelled` is forwarded to the backends of the calls in flight, then those calls end without an answer.

**Cost.** The agent starts one bridge per entry: up to three `polaris` processes per session beside agent-browser. An idle bridge measured 14 MB RSS (compiled, darwin-arm64); it loads no Effect, and `main.ts` loads `platform/processes.ts` only on Windows, which took it down from 21 MB. An idle gateway measured 18 MB (the bridge 16 MB on the same build, 0.12.1 dev, darwin-arm64), and replaces agy's three bridges; it starts agent-browser only when a browser tool is first used.

**Approvals.** A tool call on these servers asks through `session/request_permission` like any other, by the permission mode. ACP has no per-tool approval setting, and how a request names an MCP tool differs per Harness, so Codex's pre-approvals (`visualize`, and `polaris_desktop`, whose apps Polaris gates itself) are per Harness: `preApproved` in `harnesses.ts`, allowed once under every permission mode. Antigravity CLI is described below. Cursor CLI names them in the raw input `{providerIdentifier, toolName}` of its `tool_call_update` and in the request title `<server>-<tool>: <tool>` (2026.12.01); its matcher takes only kind `other` and only a server name this session was handed in `mcpServers` (the matcher gets them as `injected`). Copilot has none yet.

**Antigravity CLI's MCP calls.** agy 1.6.3 names every one `call_mcp_tool`, says its kind is `execute`, and puts `{ServerName, ToolName, Arguments}` in the raw input (`testing/fixtures/antigravity-1.6.3-gateway.json`; 1.5.21 sent `mcp_<server>_<tool>` with kind `other`, still read). Polaris takes the kind as `other`, so `auto` asks for an MCP call instead of allowing it as a command. The gateway's `search` and `describe` are allowed (they only read), and its `call` only when every call in it names a pre-approved tool (`polaris*.visualize`, `polaris_desktop.*`); the session must have been handed `polaris`.

One gateway request can run several tools, so its approval names each. Remembering it stores those exact `server.tool` names for this session and answers agy once, never always; a later request is allowed when every tool in it is remembered or pre-approved (ENG-1720). A gateway request that can't be read is asked every time. agy asks nothing for a tool its own settings allow: with `mcp(*)` in the user's `~/.gemini/antigravity-cli/settings.json`, no gateway call reaches Polaris for approval, in any permission mode.

## Turns

`sendTurn` sends `session/prompt` and returns once it is written: text, then each attachment. An image goes inline as an `image` block (base64) when the agent declares `promptCapabilities.image` and the file is at most 20 MB; anything else is a `resource_link` to its staged file. The response ends the Turn:

| `stopReason` | `TurnEnded` |
|---|---|
| `end_turn` | `completed` |
| `cancelled` | `interrupted` |
| `max_tokens`, `max_turn_requests`, `refusal` | `failed`, with why |
| JSON-RPC error | `failed`, with its message |

One Turn at a time; `steer` isn't in ACP v1, so it fails and the capability is off. `interrupt` sends `session/cancel` and answers the Turn's open permission requests `cancelled` (ACP requires it), withdrawing them (`ApprovalWithdrawn`).

## Event mapping

| `session/update` | HarnessEvent |
|---|---|
| `agent_message_chunk` | `ItemDelta` on an open `AssistantMessage`. A chunk that is only fx's own notice (`skill discovery warning: …`, `[context] skill …`) and doesn't continue an open message goes to the Daemon log instead |
| `agent_thought_chunk` | `ItemDelta` on an open `Reasoning`; its first chunk makes it live (`ItemUpdated`) and it completes timed from that chunk to its close |
| `usage_update` | `ContextUsed { usedTokens: used, windowTokens: size }` |
| `tool_call`, `tool_call_update` (merged by id) | `ItemUpdated` while pending or in progress, `ItemCompleted` once completed or failed. `execute` → `CommandExecution` (command from `rawInput.command`, output from its text content, exit code from `rawOutput.exit_code`/`exitCode`); `edit`/`delete`/`move` with diffs or locations → `FileChange` (a diff without `oldText` is an add); anything else → `ToolCall` |
| `tool_call` named `call_mcp_tool` (Antigravity CLI) | a `ToolCall` with its MCP server and tool, never a command. A gateway `call` is one `ToolCall` per tool in it (`polaris.visualize`), with that tool's input, status and result from the gateway's frames (`cli/mcpGateway/callFrames.ts`); the first keeps the call's id, the rest are `<id>:<n>`. A result that can't be split stays whole on the first |
| `plan` | `ItemUpdated` with the `Plan` (`<turn>:plan`); completed once when the Turn ends |
| `tool_call` named `update_steps` (Antigravity CLI's to-do tool, `steps.ts`) | the same `Plan`, from `rawInput.steps` (`title`; `done` → completed); no tool row |
| `session_info_update` with a title | `TitleSuggested` |
| `notice` with severity `error` | `ItemCompleted` with an `Error` item |
| `current_mode_update`, `config_option_update` | kept as session state |
| `user_message_chunk`, `available_commands_update` (kept by `commands.ts`), compaction | ignored |

ACP text chunks have no end marker, so a text item stays open until something else happens in the Turn (a tool call, the other kind of text, a new `messageId`) or the Turn ends, and is then completed once.

## Approvals

`session/request_permission` becomes Needs You unless the permission mode lets its tool kind through, in which case Polaris answers `allow_once` itself (an agent that offers no `allow_once` is asked instead: Polaris never picks `allow_always` unasked):

| Permission mode | Let through without asking |
|---|---|
| plan | `read`, `search`, `think` |
| supervised | `read`, `search`, `think` |
| auto-edits | those, `edit`, `move` |
| auto | those, `execute`, `fetch` |
| full-access | everything |

`elicitation/create` in form mode becomes a `question` approval: the message is its title and each form field a question (an enum's titles, or Yes and No for a boolean, as options; an array takes several). Answer → `accept` with content typed by field (a chosen title gives its value; text that isn't a number leaves a number field out), Allow → `accept` with each field's default or first choice, Deny → `decline`; a withdrawn request (interrupt, Turn end) → `cancel`. Outside a Turn it is answered `cancel`, and a mode other than `form` `decline`.

The approval's kind is `command` for `execute`, `file-change` for `edit`/`delete`/`move`, else `tool`; its detail is the command, the paths, or the raw input. A command's starts with a note for each field that changes what runs (`commandFields` in `permissions.ts`), and for any Polaris doesn't know. `respond`: Allow → `allow_once`, else `cancelled` (`allow_always` only when `remember`), Deny → `reject_once`, Answer → the option whose name or id matches, else `cancelled`. A denied tool call is completed as `declined`.

The Harness's own policy still applies on its side: when a session offers modes (or a "mode" config option), the permission mode also selects the first matching id from `MODE_IDS` in `harnesses.ts` (for example `yolo` for full-access, `default` for supervised). Plan selects the agent's `plan` (or `architect`) mode; an agent without one gets its supervised mode, so the user gets supervised behaviour: Polaris asks before every edit and command, and the agent isn't told to plan. Full access selects `auto` when the agent has no full-access mode, and Polaris allows every request that still arrives. Antigravity CLI's modes, from a real `session/new` (1.5.21): `default` (supervised), `accept-edits` (auto-edits), `auto` (auto and full access), `plan`; it is never started with `--dangerously-skip-permissions`. Under `auto` agy ran edits and commands (`rm -rf` included) without asking and still asked for every MCP tool call. Copilot's mode ids weren't checked against its binary.

A Polaris Subagent below full access requires the Harness to report its native permission mode at open, after a change, and before Polaris sends a prompt (ADR 0143). An empty `session/set_mode` response is not a report. A capped plan cannot fall back to supervised. If the Harness cannot confirm the mode, Polaris refuses the Turn; choose a supported mode within the parent's cap or use a different Harness.

## Models and effort

Through session config options (ACP's current way; the unstable `session/set_model` is not used): the `select` option in the `model` category is the Model, the one in `thought_level` the effort. Before each Turn (and at open) the driver sends `session/set_config_option` for a Model or effort that differs from the session's and that the Harness offers; anything else is left as it is. `listModels` opens a throwaway session in `~/.polaris/acp/<kind>` (closed at once when the Harness declares `close`) and lists the Model choices. ACP gives effort choices for the current Model only, so every Model lists those.

A dedicated Harness with `modeOnArgv` uses argv for both permission mode and Model. When either changes, the next Turn stops the old process and reopens the same cursor with `session/resume`, or `session/load` with replay suppressed. The session keeps its MCP entries and its event stream across the restart. A saved cursor requires resume or load support, including on Retry. A committed Stop cancels a pending resume, including a reopen from Dormant. The Daemon closes the connection and ends the Turn as Interrupted without sending the prompt. Effort still uses session config options when offered.

For an Engine Turn, Polaris answers permissions from the committed mode and cancels new requests after a committed Stop. During a reopen, any mode change that may be stricter than the running process stops the Turn. The mode change and its Stop are recorded together. A committed Stop cancels a stalled first open as well as a reopen. The next Turn opens with the selected argv. Loosening keeps the current process mode until the next Turn.

## Commands

ACP agents announce their commands per session (`available_commands_update`); there is no way to ask without one. The driver keeps the latest report per directory (`commands.ts`) and `listCommands(cwd)` returns it: empty until a session in that directory has reported. Each is a `text` command (sent as `/name args` in the prompt, which ACP agents read), its `input.hint` the argument hint. A Harness's `hiddenCommands` are left out: Antigravity CLI's `/browser`, since `polaris_browser` is the session's browser; its `/goal`, `/teamwork`, `/compact`, `/plan`, `/schedule` and `/boost` pass through as text.

## In Terminal

No co-attach (`liveCoAttach: false`): the engine closes the session and hands off. Copilot reopens it with `copilot --resume=<session id>`, Antigravity CLI with `agy --conversation <session id>` (its ACP session id is its conversation id).

## Availability

After `--version`, availability can check sign-in with `agy usage --json`, `cursor-agent status`, `fx status --json`, or `muse usage`, depending on the Harness. The first report doesn't wait for Antigravity CLI or Muse Code usage checks. Copilot CLI has no status command: if `$COPILOT_HOME` (default `~/.copilot`) is absent, it reports `needs-sign-in`; otherwise it reports `unknown` until a session starts. See [Harness availability](../availability/README.md#detecting-sign-in-without-credentials) for each probe's behavior.

`minVersion`: Antigravity CLI `1.5.21`, the release this was built and measured against. Copilot CLI `1.0.0`, its first general release (ACP, session load and effort config predate it).

Side effects, measured with Antigravity CLI 1.5.21 and Copilot CLI 1.0.89 in an empty home: `agy --version` writes nothing, so it needs no scratch home. `copilot --version` unpacks its own package cache into `~/Library/Caches/copilot` (the same on every start of that version); nothing else.

## Cursor CLI

Measured on 2026.12.01-2cce722 with a real `initialize`, `session/new` and Turns (`testing/cursor.ts` holds the captures):

- `initialize`: `loadSession`, `mcpCapabilities` http and sse, `promptCapabilities.image`, `sessionCapabilities.list`; no `resume`, no `close`. Resume is `session/load`; listing Models leaves its throwaway session open until the process stops.
- Modes `agent`, `plan`, `ask` (also as the `mode` config option). `agent` applies file edits without a permission request and asks only for shell commands outside its allowlist (`~/.cursor/cli-config.json`). So auto-edits, auto and full access select `agent` (Polaris answers by mode as usual), plan selects `plan`, and **supervised is refused** at open, on a switch and in `validatePermissionMode` (`refusedModes`): Cursor can't ask before edits over ACP.
- Models: the `model` config option, ids with bracketed parameters (`composer-2.5[fast=true]`); effort is part of the id, there is no `thought_level` option, so Models list no efforts.
- MCP: it starts every stdio entry itself, with no trust prompt (no `--approve-mcps` needed over ACP), and calls tools through its own `CallDynamicTool`.
- Read-only (the Reviewer) stays refused: its file tools read anywhere and `--sandbox enabled` only covers its shell (and would apply to the shared process).
- No terminal handoff: ACP sessions live in `~/.cursor/acp-sessions`, which `cursor-agent --resume` doesn't read.

## fx

fx 0.0.18 runs one active Agent Session per ACP process. The driver starts it with `--permission-mode` and, when selected, `--model`. Supervised selects `ask`, auto selects `auto`, and full access selects `full-access`. Auto-edits and plan are refused. A mode or Model change reopens the saved cursor in a fresh process. Model listing reads the current provider's `model` option. Provider selection stays in fx.

Only ask mode forwards permissions to Polaris. Polaris matches the exact MCP server and tool from the preceding `session/update` for that call. It pre-approves `visualize`, `verdict` and `polaris_desktop` calls on its injected servers. Without that update's structured identity, each request goes to the user for approval, including repeats. In auto, fx reviews tool calls itself and may hold a call without asking Polaris. fx can run as a Constellation Worker under supervised, auto, full access, or a planning Lead (the Worker starts supervised). A held Claim that leaves the Worker idle follows the existing nudge and Stopped notification path. Lead and Navigator support are tracked in ENG-1264.

An Auto Edits Lead cannot dispatch fx Workers. Polaris rechecks the Lead's mode
when the owner commits a placement and when a local Worker commits its first
Turn. A remote fx Worker whose placement was committed before the Lead switched
to Auto Edits starts from its mirrored assignment in its dispatched mode.
Running Workers keep their dispatched mode.

fx sends tool summaries without ACP diffs or locations. Polaris captures Git checkpoints before and after the Turn, which provide its diff and Review range. Terminal handoff resumes the closed session with `fx --resume <session id>`. Plan Limits and Polaris steering are unavailable.

Availability probes `fx --version` without a scratch home. fx uses `$FX_HOME` or `~/.fx` and owns provider credentials. A credential storage or refresh refusal during initialization points the user to `fx login` on the Host. See [fx ACP measurements](../../../../../docs/research/fx-acp.md).

## Muse Code

Each Muse Code Agent Session gets a dedicated `muse acp --trust-workspace` process, but only for a folder Muse already trusts. Muse 1.4.28 checks the canonical folder first, then its Git checkout root; a linked worktree has a separate root, and an explicit folder decision overrides the root. Polaris reads Muse's `trust.json` at each start and never writes it. Saved cursors must belong to the checked folder. Model listing runs separately without `--trust-workspace` or session MCP entries.

Muse ignores ACP `mcpServers`; the trust flag is required to load servers passed as `-c mcpServers.<name>.command=<JSON string>` and `.args=<JSON array>`. It also enables workspace hooks, skills, rules, and plugin configuration. Startup servers do **not** replace servers from `.mcp.json` or the user's settings. Polaris refuses to open or resume if it sees a `.mcp.json` in the Workspace or an ancestor. Muse has no option that ignores project servers (checked on 1.5.5), so `museGuard.ts` watches the folder and its ancestors while Muse starts and opens the session: a `.mcp.json` that appears, or a path that starts leading elsewhere, stops Muse and fails the open. This detects a change and doesn't prevent one; ADR 0155 states what remains. Muse loads the user's own settings servers natively.

Polaris MCP, Simulator and desktop URLs stay in private bridge files; only the paths reach argv. A stdio server with its own env starts through `polaris mcp-stdio <file>`. The private file holds its argv and env, so Muse and its shell commands don't inherit the values Polaris set for that server. This does not sandbox files or change the Host environment Muse already inherits.

ACP selects `onRequest` for auto and `allowAll` for full access; the open fails if Muse cannot apply the requested mode. In auto, Muse runs MCP tool calls without asking. Its rules can also run edits and commands without asking, so supervised, auto-edits and plan are refused. If Muse does not confirm a live switch from full access to auto, Polaris stops the dedicated process and reports the stopped turn. When Muse does ask, Polaris only pre-approves kind `other` calls named `mcp__<server>__<tool>`, limited to the injected `polaris_desktop` and `visualize` or `verdict` on `polaris`/`polaris_<n>`. It withholds pre-approval when a user server could produce the same flattened name.

Models are listed and switched through config option `model`. Terminal handoff uses `muse resume <session id>`. The config directory is `$XDG_CONFIG_HOME/muse` or `~/.config/muse`; availability uses `muse usage` and points an unsigned-in user to `muse login`. The Daemon disables the launcher's background update and automatic login for its noninteractive runs. Constellation roles are not advertised until verified (ENG-1406); Plan Limits are tracked in ENG-1403.

## Tests

- `processPerSession.slow.test.ts`: dedicated processes and argv, isolated Model listing, close and crash, and settings changes that reopen the same cursor through resume or load.

- `AcpDriver.slow.test.ts`: the driver against `testing/fakeAgent.ts` run as a real process. A full Turn (text, thoughts, a tool call, a plan, a title); approvals (Allow with remember, Deny marks declined, auto-allowed by mode); interrupt; one Turn at a time and no steer; not signed in; resume by `session/load` (replay dropped) and by `session/resume`; Model and effort via config options and `listModels`; permission mode → session mode; a form elicitation asked, answered and withdrawn; an image inline or linked by `promptCapabilities.image`; one shared process, a crash, and a new process after it; terminal handoff; close.
- `constellation.slow.test.ts`: a worker's bridge entry in `session/new` and on resume for an agent with no `mcpCapabilities`; the fake agent starts the entry as a real `polaris mcp-bridge` process, lists the tools and calls `progress` through it to the real loopback endpoint; the spawn spec carries no token or URL, the file is 0600 and goes with the session.
- `toolServers.slow.test.ts`: the three tool servers by name, the Browser's entry as agent-browser's own, a `polaris_desktop` call through the bridge to the real server over a fake agent-desktop, and no entry where the Host has no Simulator or desktop.
- `bridgeFiles.test.ts`, `../../cli/mcpBridge.test.ts`, `elicitation.test.ts`: the files' lifetime and sweep; the relay's answers, cancellation and errors; forms as questions and decisions as content.
- `antigravity.test.ts`: frames recorded from the real `agy acp` 1.5.21 (`testing/fixtures/antigravity-turn.jsonl`: one supervised Turn with a file write, a command and two calls on a stdio `polaris` server; paths rewritten to `/repo`, user skills dropped from the command list): mode mapping, Models and effort, `/browser` hidden, which requests Polaris answers per mode and its pre-approvals, and the Turn's items. Record a new one with `POLARIS_ACP_TRACE`.
- `agyGateway.test.ts`: requests and updates recorded from the real `agy acp` 1.6.3 through the gateway: approvals, what a remembered Allow covers, and the items.
- `antigravity.nightly.test.ts`: a real agy Turn in full access with a worker's tools: `auto` mode and the effort set by config option, every request agy still sends allowed by Polaris, and `progress` through the real bridge to the Constellation. It gives agy its own `--gemini-dir`, so a user's saved `mcp(*)` rule doesn't hide the requests; the sign-in is agy's own. Skips without `agy`.
- `muse.test.ts`: dedicated argv, permission modes, and MCP pre-approvals. `muse.slow.test.ts`: one real Turn through the bridge and a stdio browser fixture, skipped without `muse`.
- `museGuard.test.ts`: a `.mcp.json` or another folder arriving during `session/new`, `session/resume` or `session/load` stops Muse; other files don't.
- `fx.test.ts`: replay the recorded ask and auto frames through the translator and permission helpers.
- `fx.slow.test.ts`: credential setup error and an opt-in signed-in Turn (`POLARIS_E2E_FX=1`).
- `cursor.slow.test.ts`: Cursor CLI's captured `initialize` and session on the fake agent: modes per permission mode, supervised refused, Polaris tools pre-approved and others asked, Models.
- `cursor.e2e.slow.test.ts`: one real Turn on the signed-in Cursor CLI (skipped where it's missing or signed out): a worker's `progress` through the real bridge, asked and recorded; `visualize` run unasked.
- `e2e.test.ts`: one real tiny Turn against an installed Harness (its own sign-in and quota):

  ```sh
  POLARIS_E2E_ACP=copilot bun test apps/daemon/src/harness/acp/e2e.test.ts
  POLARIS_E2E_ACP=antigravity bun test apps/daemon/src/harness/acp/e2e.test.ts
  # Another ACP agent under that driver, e.g. an adapter:
  POLARIS_E2E_ACP=copilot POLARIS_E2E_ACP_ARGV='["/path/to/codex-acp"]' bun test apps/daemon/src/harness/acp/e2e.test.ts
  ```

  `POLARIS_ACP_TRACE=<file>` appends every JSON-RPC frame.

## Gaps

- `usage_update`'s cost and `PromptResponse.usage` (where agy reports input, output, cached and thought tokens) are ignored: `HarnessEvent` has no Usage event yet.
- Sign-in is only known when a session starts for Copilot; the other ACP Harnesses have readiness probes (see `../availability/README.md`).
- Unstable ACP methods (`session/fork`, `session/set_model`, `providers/*`) aren't used, so Fork and Model choice on Harnesses without config options are unavailable.
- URL-mode elicitation and elicitations outside a session (`requestId`-scoped, e.g. during sign-in) aren't offered or answered.
- Tool calls on Polaris's own servers are pre-approved for Antigravity CLI, Cursor CLI, fx and Muse Code (see MCP servers, Approvals).
- The gateway is tested against the real `agy` (`antigravity.nightly.test.ts`: one call runs `polaris.status`, a stdio browser fake's tool and `polaris.progress`), the bridge against Cursor CLI (`cursor.e2e.slow.test.ts`); Copilot's use of the bridge is untested.
- Antigravity CLI: read-only stays refused. `agy acp --sandbox` in `plan` mode still wrote outside the workspace once a request was allowed (an approved `touch` outside `cwd` succeeded), so nothing but Polaris's answers would hold a Reviewer to its checkout.
- Antigravity CLI's limits: `_meta.antigravity` carries only the plan tier (`initialize`, `session/new`), and `usage_update` only context used and size; no quota or reset time, so it reports no Plan Limits.
- Cursor CLI: no supervised mode, no steer, no effort, no terminal handoff, no `session/close`.
