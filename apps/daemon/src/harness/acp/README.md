# ACP Harness driver

One `HarnessDriver` (`../HarnessDriver.ts`) for every curated Harness that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP v1, stable methods only), driving the user's own, unmodified binary as an ACP agent on stdio. Linear: ENG-208; decisions in ENG-199; research in `docs/research/multi-model-harnesses.md`.

Catalogue Harnesses on this driver: **Gemini CLI** (`gemini --acp`), **GitHub Copilot CLI** (`copilot --acp`) and **Cursor CLI** (`cursor-agent acp`; see "Cursor CLI" below).

## Files

| File | Role |
|---|---|
| `harnesses.ts` | Host-side data per Harness: binary, `POLARIS_<KIND>` override, ACP argv, config directory, scratch-home variable, TUI resume argv; and the permission mode → session mode ids. Plain data: the availability probe and the registry read it without loading the driver. |
| `AcpDriver.ts` | `makeAcpDriver`: the shared agent process (an `RcRef`), `probe`, `listModels`, `open`. Loaded by `../registry.ts` on first use (ENG-196). |
| `AgentConnection.ts` | Spawns the agent, speaks newline-delimited JSON-RPC 2.0, sends `initialize`, and routes `session/update` and `session/request_permission` to the session they name. |
| `AcpSession.ts` | One Agent Session = one ACP session: start/resume, Turns, approvals, interrupt, settings. |
| `constellation.ts` | The Constellation tools: each attachment's loopback MCP as a stdio bridge entry in `mcpServers`, and the instructions for the first Turn's context block. |
| `toolServers.ts` | The Daemon's other MCP servers for a session: `polaris_browser`, `polaris_simulator`, `polaris_desktop`. |
| `bridgeFiles.ts` | The private file behind each bridge entry, and the entry itself (`polaris mcp-bridge <file>`). The relay is `../../cli/mcpBridge.ts`. |
| `prompt.ts` | A Turn's prompt as content blocks: text, images inline when the agent takes them, other attachments as links. |
| `elicitation.ts` | A form the agent asks the user to fill in (`elicitation/create`) as a question, and the decision as its content. |
| `translate.ts` | `session/update` → `HarnessEvent`s. |
| `permissions.ts` | Which requests Polaris answers itself by permission mode, how a request reads as an approval, which option a decision picks. |
| `models.ts` | Models and effort from session config options. |
| `protocol.ts` | Effect Schemas for the fields the driver reads, each checked at compile time against `@agentclientprotocol/sdk`'s types (a type-only dev dependency: nothing from it loads at runtime). |
| `testing/` | `fakeAgent.ts`, a scriptable ACP agent run as a real process, and test helpers. |

## Process model

One agent process per Harness per Host serves all of its Agent Sessions (ACP multiplexes sessions by id). It starts with the first `open` and stops when the last session's scope closes; the binary is looked up at each start, so a Harness installed after the Daemon started is found. If it crashes, every open session gets `Exited { error }` (with the last lines of its stderr) and the next `open` starts a new one.

`initialize` offers the agent no file system and no terminal (`fs` and `terminal` false): the Harness uses its own tools, and Polaris sees them as tool calls. It offers form elicitation (`elicitation: { form: {} }`), not URL mode. Polaris never calls `authenticate` or `logout` (ADR 0001).

## Sessions

- **Start**: `session/new { cwd, mcpServers }`. An agent that answers `-32000` (auth required) isn't signed in: `open` fails with "\<Harness\> isn't signed in on this host." plus the catalogue's sign-in line. The session id is the cursor (`CursorAssigned`).
- **Resume**: `session/resume` when the agent declares `sessionCapabilities.resume`, else `session/load` (declared by `loadSession`), whose history replay is dropped: the engine already has it. An agent that declares neither starts a new session, with a new cursor.
- **Polaris tools**: see "MCP servers" below. The first Turn after start or resume carries the Polaris context block (`polarisInstructions`), with each attachment's instructions.
- **Close**: `session/close` when declared; the process stops with the last session.

## MCP servers

Every session gets the Daemon's MCP servers in the `mcpServers` of `session/new`, `session/resume` and `session/load`, under the names Claude Code and Codex use, all as **stdio** entries. Stdio is the one transport every ACP agent takes (`mcpCapabilities` only adds HTTP and SSE, and Antigravity's `agy acp` declares neither), so the driver never reads that capability.

| Name | Entry | When |
|---|---|---|
| `polaris`, `polaris_<n>` | bridge to the attachment's loopback MCP (`mcp/http.ts`) | one per Constellation attachment: a worker, a Lead, a plain session's bootstrap |
| `polaris_browser` | `agent-browser mcp --tools core`, as for Codex (`../browser/`) | the relay and the binary are there |
| `polaris_simulator` | bridge to the session's Simulator URL | the Host can run Simulators |
| `polaris_desktop` | bridge to the session's computer use URL | the Host has a desktop: every tool when Ready, `request_computer_use` when Off or NeedsSetup |

A read-only session gets none (the driver refuses to open one anyway). A missing Browser, Simulator or desktop server leaves its entry out; a Constellation attachment whose entry can't be written fails the open, since a worker without its tools can't claim.

**The bridge.** The Daemon's servers are loopback HTTP whose URL path is the session's token. `polaris mcp-bridge <file>` (`cli/mcpBridge.ts`) is a stdio MCP server that posts each JSON-RPC line to the URL in `<file>` and writes the answer back; requests run side by side, `notifications/cancelled` is forwarded and then aborts the request in flight, and a Daemon that is gone or a revoked token answers the request with a JSON-RPC error. It refuses a URL that isn't `http://127.0.0.1`.

**No token on argv or in env.** The entry is `{ name, command: <polaris>, args: ["mcp-bridge", <file>], env: [] }`: `ps` and the agent's commands see a path. The file is `~/.polaris/mcp-bridge/<kind>/<session>.<name>.<nonce>.json` (`{"url": …}`), user-only like the Browser's config: mode 0600 in a 0700 directory, `writePrivateFile`'s DACL on Windows. Each open writes its own file and its scope's close removes it, so a Harness replacement can't lose a fresh one; the driver's first write removes what an earlier Daemon left.

**Cost.** The agent starts one bridge per entry: up to three `polaris` processes per session beside agent-browser. An idle bridge measured 14 MB RSS (compiled, darwin-arm64); it loads no Effect, and `main.ts` loads `platform/processes.ts` only on Windows, which took it down from 21 MB.

**Approvals.** A tool call on these servers asks through `session/request_permission` like any other, by the permission mode, except Codex's pre-approvals: a `polaris`/`polaris_<n>` server's `visualize` and `verdict`, and every `polaris_desktop` tool (whose apps Polaris gates itself), are allowed once without asking under every mode (`permissions.ts`, `preApproved`). ACP has no field naming the server and tool, so this reads Cursor CLI's naming (raw input `{providerIdentifier, toolName}`, or the request title `<server>-<tool>: <tool>`), only for a Harness that opts in (`preApprovesPolarisTools`, Cursor CLI alone), only for a request of kind `other`, and only on a server name this session was handed in `mcpServers`. Every other request is asked by the mode.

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
| `agent_message_chunk` | `ItemDelta` on an open `AssistantMessage` |
| `agent_thought_chunk` | `ItemDelta` on an open `Reasoning`; its first chunk makes it live (`ItemUpdated`) and it completes timed from that chunk to its close |
| `usage_update` | `ContextUsed { usedTokens: used, windowTokens: size }` |
| `tool_call`, `tool_call_update` (merged by id) | `ItemUpdated` while pending or in progress, `ItemCompleted` once completed or failed. `execute` → `CommandExecution` (command from `rawInput.command`, output from its text content, exit code from `rawOutput.exit_code`/`exitCode`); `edit`/`delete`/`move` with diffs or locations → `FileChange` (a diff without `oldText` is an add); anything else → `ToolCall` |
| `plan` | `ItemUpdated` with the `Plan` (`<turn>:plan`); completed once when the Turn ends |
| `session_info_update` with a title | `TitleSuggested` |
| `notice` with severity `error` | `ItemCompleted` with an `Error` item |
| `current_mode_update`, `config_option_update` | kept as session state |
| `user_message_chunk`, `available_commands_update`, `usage_update`, compaction | ignored |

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

The approval's kind is `command` for `execute`, `file-change` for `edit`/`delete`/`move`, else `tool`; its detail is the command, the paths, or the raw input. `respond`: Allow → `allow_once`, else `cancelled` (`allow_always` only when `remember`), Deny → `reject_once`, Answer → the option whose name or id matches, else `cancelled`. A denied tool call is completed as `declined`.

The Harness's own policy still applies on its side: when a session offers modes (or a "mode" config option), the permission mode also selects the first matching id from `MODE_IDS` in `harnesses.ts` (for example `yolo` for full-access, `default` for supervised). Plan selects the agent's `plan` (or `architect`) mode; an agent without one gets its supervised mode, so the user gets supervised behaviour: Polaris asks before every edit and command, and the agent isn't told to plan. The mode ids for Gemini CLI and Copilot weren't checked against those binaries (neither is installed on the Host this was built on).

## Models and effort

Through session config options (ACP's current way; the unstable `session/set_model` is not used): the `select` option in the `model` category is the Model, the one in `thought_level` the effort. Before each Turn (and at open) the driver sends `session/set_config_option` for a Model or effort that differs from the session's and that the Harness offers; anything else is left as it is. `listModels` opens a throwaway session in `~/.polaris/acp/<kind>` (closed at once when the Harness declares `close`) and lists the Model choices. ACP gives effort choices for the current Model only, so every Model lists those.

## Commands

ACP agents announce their commands per session (`available_commands_update`); there is no way to ask without one. The driver keeps the latest report per directory (`commands.ts`) and `listCommands(cwd)` returns it: empty until a session in that directory has reported. Each is a `text` command (sent as `/name args` in the prompt, which ACP agents read), its `input.hint` the argument hint.

## In Terminal

No co-attach (`liveCoAttach: false`): the engine closes the session and hands off. Copilot reopens it with `copilot --resume=<session id>`. Gemini CLI's `--resume` takes only `latest` or a list index, so it has no terminal command.

## Availability

`../availability/probe.ts` probes each Harness with `--version` only; ACP Harnesses have no sign-in status command. A Host without the Harness's config directory (`$GEMINI_CLI_HOME/.gemini` or `~/.gemini`; `$COPILOT_HOME` or `~/.copilot`) has never run it: `needs-sign-in`. Otherwise the status is `unknown` ("reports its sign-in when a session starts"), and an `open` that isn't signed in fails with the sign-in hint.

`minVersion`: Gemini CLI `0.33.0`, the first with `--acp` (earlier releases only have `--experimental-acp`). Copilot CLI `1.0.0`, its first general release (ACP, session load and effort config predate it).

Side effects, measured with Gemini CLI 0.61.0 and Copilot CLI 1.0.89 in an empty home: `gemini --version` writes `~/.gemini/projects.json` temp files, so it runs with `GEMINI_CLI_HOME` on an empty scratch directory that is removed afterwards and the home stays empty. `copilot --version` unpacks its own package cache into `~/Library/Caches/copilot` (the same on every start of that version); nothing else.

## Cursor CLI

Measured on 2026.12.01-2cce722 with a real `initialize`, `session/new` and Turns (`testing/cursor.ts` holds the captures):

- `initialize`: `loadSession`, `mcpCapabilities` http and sse, `promptCapabilities.image`, `sessionCapabilities.list`; no `resume`, no `close`. Resume is `session/load`; listing Models leaves its throwaway session open until the process stops.
- Modes `agent`, `plan`, `ask` (also as the `mode` config option). `agent` applies file edits without a permission request and asks only for shell commands outside its allowlist (`~/.cursor/cli-config.json`). So auto-edits, auto and full access select `agent` (Polaris answers by mode as usual), plan selects `plan`, and **supervised is refused** at open, on a switch and in `validatePermissionMode` (`refusedModes`): Cursor can't ask before edits over ACP.
- Models: the `model` config option, ids with bracketed parameters (`composer-2.5[fast=true]`); effort is part of the id, there is no `thought_level` option, so Models list no efforts.
- MCP: it starts every stdio entry itself, with no trust prompt (no `--approve-mcps` needed over ACP), and calls tools through its own `CallDynamicTool`.
- Read-only (the Reviewer) stays refused: its file tools read anywhere and `--sandbox enabled` only covers its shell (and would apply to the shared process).
- No terminal handoff: ACP sessions live in `~/.cursor/acp-sessions`, which `cursor-agent --resume` doesn't read.

## Tests

- `AcpDriver.slow.test.ts`: the driver against `testing/fakeAgent.ts` run as a real process. A full Turn (text, thoughts, a tool call, a plan, a title); approvals (Allow with remember, Deny marks declined, auto-allowed by mode); interrupt; one Turn at a time and no steer; not signed in; resume by `session/load` (replay dropped) and by `session/resume`; Model and effort via config options and `listModels`; permission mode → session mode; a form elicitation asked, answered and withdrawn; an image inline or linked by `promptCapabilities.image`; one shared process, a crash, and a new process after it; terminal handoff; close.
- `constellation.slow.test.ts`: a worker's bridge entry in `session/new` and on resume for an agent with no `mcpCapabilities`; the fake agent starts the entry as a real `polaris mcp-bridge` process, lists the tools and calls `progress` through it to the real loopback endpoint; the spawn spec carries no token or URL, the file is 0600 and goes with the session.
- `toolServers.slow.test.ts`: the three tool servers by name, the Browser's entry as agent-browser's own, a `polaris_desktop` call through the bridge to the real server over a fake agent-desktop, and no entry where the Host has no Simulator or desktop.
- `bridgeFiles.test.ts`, `../../cli/mcpBridge.test.ts`, `elicitation.test.ts`: the files' lifetime and sweep; the relay's answers, cancellation and errors; forms as questions and decisions as content.
- `cursor.slow.test.ts`: Cursor CLI's captured `initialize` and session on the fake agent: modes per permission mode, supervised refused, Polaris tools pre-approved and others asked, Models.
- `cursor.e2e.slow.test.ts`: one real Turn on the signed-in Cursor CLI (skipped where it's missing or signed out): a worker's `progress` through the real bridge, asked and recorded; `visualize` run unasked.
- `e2e.test.ts`: one real tiny Turn against an installed Harness (its own sign-in and quota):

  ```sh
  POLARIS_E2E_ACP=copilot bun test apps/daemon/src/harness/acp/e2e.test.ts
  POLARIS_E2E_ACP=gemini  bun test apps/daemon/src/harness/acp/e2e.test.ts
  # Another ACP agent under that driver, e.g. an adapter:
  POLARIS_E2E_ACP=copilot POLARIS_E2E_ACP_ARGV='["/path/to/codex-acp"]' bun test apps/daemon/src/harness/acp/e2e.test.ts
  ```

  `POLARIS_ACP_TRACE=<file>` appends every JSON-RPC frame.

## Gaps

- `usage_update` (context used and cost) and `PromptResponse.usage` are ignored: `HarnessEvent` has no Usage event yet.
- Sign-in is only known when a session starts; availability reports `unknown` for an installed Harness that has run before.
- Unstable ACP methods (`session/fork`, `session/set_model`, `providers/*`) aren't used, so Fork and Model choice on Harnesses without config options are unavailable.
- URL-mode elicitation and elicitations outside a session (`requestId`-scoped, e.g. during sign-in) aren't offered or answered.
- Tool calls on Polaris's own servers are pre-approved only where the Harness names them as Cursor CLI does (see MCP servers, Approvals).
- The bridge has run under a real Harness only for Cursor CLI (`cursor.e2e.slow.test.ts`).
- Cursor CLI: no supervised mode, no steer, no effort, no terminal handoff, no `session/close`.
- Gemini CLI has no terminal handoff (see In Terminal).
