# Harnesses

One driver per Harness (`claude/`, `codex/`, `opencode/`, `acp/`, and `bench/` for benchmarks), each implementing `HarnessDriver.ts`; `registry.ts` loads them on first use. Each driver's README has its design and its event mapping.

## Feature parity

What each Harness gets, as of ENG-1398. Declared capabilities live in `capabilities.ts`; a gap is reported false and never emulated.

| | Claude Code | Codex | OpenCode 2 | Antigravity CLI | Cursor CLI | Copilot | fx | Muse Code |
|---|---|---|---|---|---|---|---|---|
| Driven over | Agent SDK | app-server | `/api` (2.4.3+) | ACP, `agy acp` | ACP, `cursor-agent acp` | ACP | ACP, `fx acp` | ACP, `muse acp` |
| Daemon tools (`polaris`, browser, desktop, simulator) | yes | yes | client-MCP WebSockets, per-session names and caller check | one stdio `polaris mcp-gateway` (search, describe, call; ENG-1065) | stdio via `polaris mcp-bridge` | stdio via `polaris mcp-bridge` | stdio via `polaris mcp-bridge` | stdio via startup settings; HTTP backends via `polaris mcp-bridge` |
| `visualize`, `polaris_desktop` pre-approved | yes | yes | by ruleset | search, describe; a call whose targets all are | yes | no | yes in ask mode | yes, when Muse asks |
| Constellation worker | yes | yes | yes | yes | yes | yes | yes, except under an Auto Edits Lead | not yet verified |
| Permission modes | all | all | all | all (full access = `auto` + Polaris allows) | no supervised | all | supervised, auto, full access | auto (Muse runs MCP tools without asking), full access |
| Reviewer (read-only) | yes | yes | refused | refused | refused | refused | refused | refused |
| Steer | yes | yes | yes | no | no | no | no | no |
| Take a steer back (`RecallSteer`) | while queued (`cancel_async_message`) | no: taken in | while in the inbox (`DELETE …/inbox/{id}`) | n/a | n/a | n/a | n/a | n/a |
| Subagents | yes | yes | child sessions | no | no | no | no | no |
| Questions to the user | yes | yes | forms | ACP elicitation (offered) | ACP elicitation (offered) | ACP elicitation (offered) | ACP elicitation (offered) | ACP elicitation (offered) |
| Plan Limits | yes | yes | `/api/experimental/usage/limits` | no (tier only) | no | no | no | no (ENG-1403) |
| Terminal | handoff + follow-along | live co-attach | live co-attach | handoff (`--conversation`) | none | handoff | handoff (`--resume`) | handoff (`resume`) |

## Setup and sign-in

Install each Harness on the Host that will run it. Polaris checks [availability](availability/README.md) there and opens the Harness's own terminal for sign-in. Install Muse Code with [Meta's launcher](https://api.meta.ai/muse-launcher.sh) (a download, not a setup guide), then run `muse login` on that Host. Its `muse usage` result reaches Clients after the first availability report.

## `harness.commands`: Skills and Slash Commands

`CommandLists.ts` answers `harness.commands` (`{ harness, cwd, refresh }`) through each driver's `listCommands(cwd)`. Every entry says how it runs (`run`):

- `text`: the Turn carries `/name args` (or `$name` for a Codex Skill, or a Codex prompt's `template`) and the Harness reads it.
- `harness`: the Turn carries it, and the driver turns it into the Harness's own call (Codex `/compact`, `/review`).
- `polaris`: the Client does `action` itself (`new-session`, `model`, `diff`, `usage`) and sends nothing.
- Commands only a Harness's terminal UI can run are not listed.

| Harness | Source | Cost |
|---|---|---|
| Claude Code | SDK `supportedCommands()` from a `claude` started in `cwd` with no prompt, classified against a table checked with 2.1.286 | ~0.75–0.9 s |
| Codex | app-server `skills/list` for `cwd`, `$CODEX_HOME/prompts`, and five built-ins | ~0.7 s |
| OpenCode | its server's `GET /api/command` and `GET /api/skill` for `cwd` | one request (plus the server's start if none runs) |
| ACP (Antigravity, Copilot, Cursor, fx, Muse Code) | the latest `available_commands_update` a session in `cwd` sent | none |

Answers are cached per Harness and directory. **Nothing runs at idle**: no timers or watchers. An answer older than 60 s is served as is and read again in the background, once; `refresh` reads again before answering; concurrent askers share one listing, and a failed listing is never cached.

## The Browser's MCP server

`browser/` gives each Claude Code, Codex and ACP session that isn't read-only the `polaris mcp-browser <binary>` stdio proxy as its MCP server `polaris_browser` (ADR 0092). It uses the session's CDP relay URL from `CdpRelay.issue` and the binary from `install/agentBrowser`. Opening a session never waits more than 10 s for it. If the relay fails or the binary isn't installed yet, the session opens without the Browser and a warning is logged, with the token redacted. A missing binary starts its install in the background, so later sessions get the Browser. OpenCode gets the same server over a WebSocket the Daemon hosts (`opencode/README.md`, Daemon tools); ACP sessions get every tool server over stdio (`acp/README.md`, "MCP servers").

- **The relay URL is never on argv or in an env var.** It sits in the session's config, `~/.polaris/browser-sessions/<sessionId>.json` (`{"cdp": url}`), named by `AGENT_BROWSER_CONFIG`. The file is user-only: mode 0600, or `writePrivateFile`'s protected DACL on Windows. The last open of the session removes it, under one lock with writes so a Harness replacement can't lose a fresh config. At Daemon start (`BrowserMcp`'s layer) each file left behind is rewritten with its session's fresh URL from `CdpRelay.issue`, since the relay rotated its tokens, or removed when the session is archived or unknown (ENG-638). Argv is out because the Claude Agent SDK puts `mcpServers` on `claude`'s command line, where `ps` shows it; `mcp --cdp` is ignored by agent-browser's tool calls anyway. An env var is out because the agent's commands and dev servers would inherit it.
- **Not pre-allowed.** It's absent from Claude's `allowedTools` and has no Codex `approval_mode`, so each call follows the session's permission mode. Codex itself lets tools annotated read-only through (snapshot, get title).
- **Tool allowlist.** The proxy runs `agent-browser mcp --tools core,network,debug`. It filters every `tools/list` page and checks `tools/call` against [the tool and argument allowlist](browser/allowlist.ts). Agents can inspect network requests and console errors but cannot switch sessions, attach to another browser or run plugins.
- Each session's agent-browser daemon is `AGENT_BROWSER_SESSION=polaris-<16 hex of the session id's SHA-256>` (`browserSessionName`; ENG-1158): agent-browser allows only `[A-Za-z0-9_-]` and a 103-byte socket path, which a worker's session id overflows. It has a 10-minute idle timeout (an attached browser otherwise never times out). Since its config is Polaris's, the user's `~/.agent-browser/config.json` can't change the attach.

## The Simulator's MCP server

`simulator/` gives each Claude Code, Codex and ACP session that isn't read-only, on a Host that can run iOS Simulators or Android Emulators (a Mac, or x64 glibc Linux), the `polaris_simulator` tools (ENG-829): `simulator_list`, `_open`, `_snapshot`, `_tap`, `_press`, `_type`, `_swipe`, `_scroll`, `_screenshot`, `_launch`, `_openurl` and `_close`. They wrap agent-device (ADR 0099), run with the Bun `install/simulator` installed them with (`BUN_BE_BUN=1 <polaris>`, or Oven's pinned Bun on a sealed macOS release), and run in the Daemon, so they work with no Desktop App open.

- **In the Daemon, not a child.** An open marks the session's shown Simulator on `SimulatorHub` (`agentOpened`, which publishes `AgentOpened`; `agentBooted` when it booted one); every call holds `agentDriving` while it runs. All of it reaches `simulator.sessionFeed`.
- **Codex** gets a loopback HTTP URL whose path is the session's random token (`http.ts`), with a 120 s tool timeout. **ACP** Harnesses get that URL through the stdio bridge, in a private file. **Claude** gets the same tools in-process (`createSdkMcpServer`), since the SDK puts `mcpServers` on `claude`'s argv, where `ps` would show a URL.
- **Bound to the session.** Each call passes the device's selector (`--platform ios --udid <id>`; Android `--serial emulator-5554` for a running emulator, `--device <AVD>` for one to boot), `--session polaris-<sessionId>`, then `--`, then the agent's values, so a value can't read as a flag. Calls run one at a time. An id that isn't a UDID is Android's.
- **Android** reaches adb and the emulator through the SDK detection found: agent-device gets `ANDROID_HOME`, `ANDROID_SDK_ROOT` and the SDK's `platform-tools` and `emulator` first on its `PATH`. Android is covered by fakes only so far; a run against a real emulator is ENG-834.
- **Slow calls answer.** A call still running after 45 s (the first open builds agent-device's runner, about a minute) says so and carries on; the same tool called again waits for it.
- **Setup in plain words.** Each call checks the Host's detected support first and returns what that platform needs as a tool error ("needs Xcode", "Xcode is finishing an update"; for Android the SDK, ffmpeg with libx264, or KVM); `simulator_list` shows each platform's devices or what it still needs, without running agent-device.
- When a session's last open ends, its agent-device session is closed; when no session has used agent-device, `agent-device daemon stop` ends its daemon (never a kill).
