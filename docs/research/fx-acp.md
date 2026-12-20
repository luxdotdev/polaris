# fx over ACP

[ENG-1252](https://linear.app/luxdev/issue/ENG-1252/fx-as-an-acp-harness-and-constellation-worker) · fx **0.0.18** · December 5, 2026 · macOS arm64

A stdio JSON-RPC client used Polaris’s ACP v1 capabilities (file and terminal client tools disabled). Each mode used a fresh scratch Git repository with `notes.txt` containing `before\n`. The first Turn edited it to `hello\n`, ran `printf "shell: "; cat notes.txt`, and called five inert tools on the injected stdio servers `polaris` and `polaris_desktop`. The fixtures capture initialize through the first prompt response in [ask mode](../../apps/daemon/src/harness/acp/testing/fixtures/fx-ask-turn.jsonl) and [auto mode](../../apps/daemon/src/harness/acp/testing/fixtures/fx-auto-turn.jsonl). Paths, generated identifiers and host-specific skill warnings are redacted.

`initialize` returned ACP v1 with `loadSession`, image and embedded context, MCP HTTP (SSE and ACP transport false), session list/resume/close/systemPrompt, and `_meta.fx.steering: true`. The sandboxed launch returned `-32600` with “Saved credential storage is unavailable. Check the saved credential, then retry.” The captures used the installed CLI’s normal sign-in access. See the [fx ACP reference](https://fx.sh/docs/using-fx/acp).

## 1. Client permission requests

fx 0.0.18 sent the following `session/request_permission` requests on the first Turn.

| Startup mode | Edit (`edit`) | Shell (`execute`) | MCP (`other`) |
| --- | ---: | ---: | ---: |
| `ask` | 1 | 1 | 5 |
| `auto` | 0 | 0 | 0 |
| `full-access` | 0 | 0 | 0 |

Each request offered these identical kind/ID pairs: `allow_once` (“Allow once”), `allow_always` (“Allow for this session”), and `reject_once` (“Reject”). The client selected `allow_once` each time. The edit and shell command succeeded in all three modes.

## 2. Auto-mode MCP calls

fx 0.0.18 completed all five stub calls in `auto`. The server logs confirmed arrival for `visualize`, `progress`, `verdict`, `snapshot` and `claim`. All completed without a client request or a denial. The time from pending ACP event to completed was 1.33–2.15 seconds per call in `auto` and at most 0.02 seconds in `full-access`.

fx documents that auto-mode MCP calls without a matching rule go through its review model (`gpt-5.6-luna` for the Codex provider). That review can hold an action if it flags the action or cannot finish. A hold is reported to the agent without an approval request to the client. The measured calls exercised the successful path. [fx permission rules](https://fx.sh/docs/configure-fx/permissions#auto-mode)

## 3. Tool updates and diffs

fx 0.0.18 sent a pending `tool_call` with `kind: "edit"`, `name: "edit_file"` and `rawInput: {path, old_string, new_string}`. The completed `tool_call_update` carried the text “edited notes.txt (6 bytes)”. Across all three captures there were no `locations` or `content.type: "diff"` blocks with `oldText`/`newText`. The shell streamed text and put the exit code at `command_result.exit_code` on its completed update.

## 4. MCP identity for pre-approvals

fx 0.0.18 used `kind: "other"` and passed the MCP arguments directly in `rawInput` (e.g. `{"text":"Notes"}`). In ask-mode permission requests, both `name` and `title` were the qualified name: `mcp_polaris_visualize`, `mcp_polaris_verdict` and `mcp_polaris_desktop_snapshot`. The corresponding `tool_call` updates used qualified `name`, bare `title` and `_meta.fx.toolCall.mcp: {server, tool}`. The permission requests omitted that metadata. Match the qualified name against the actual injected server names.

## 5. Session configuration

fx 0.0.18 returned these select options on the signed-in Codex provider.

| ID | Category | Choices | Selected |
| --- | --- | --- | --- |
| `provider` | `model` | `gateway`, `codex`, `grok` | `codex` |
| `model` | `model` | `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-daybreak-blue-latest` (retired 2026-12-18) | `gpt-6.2-sol` |
| `mode` | `mode` | `auto`, `ask`, `full-access` | startup flag |
| `effort` | `thought_level` | `auto`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra` | `medium` |
| `fast` | `model` | `false`, `true` | `false` |

Each `--permission-mode` value appeared as the current mode on `session/new`. `--model gpt-6.2-astra` changed the current Model to that ID. Opening the original ask/Sol session in a new process with `--permission-mode auto --model gpt-6.2-astra` returned both overrides on `session/resume` and `session/load`.

## 6. One active session, cancellation and recovery

fx 0.0.18 accepted a second `session/new` on the same connection in all three modes. It gave the second session a distinct ID and made it active. A separate two-session probe got `-32602` with “Session is not active” when it tried to close the first ID. Closing the second ID returned `{}`. Concurrent Agent Sessions need separate fx processes.

In each mode, a second prompt started a shell call that would write a marker after a 25-second sleep. The client cancelled during the call. fx returned `stopReason: "cancelled"` within 0.05 seconds of cancellation, and the marker remained absent after 25 seconds. After close, fresh processes reopened the original session. `session/resume` sent a session info update without replaying the Turn. `session/load` replayed both user prompts and the completed Turn’s tool calls and replies.

## 7. Terminal handoff

fx 0.0.18 reopened the closed ask-mode ACP session in a PTY with `fx --resume <sessionId>` from the same repository. The TUI rendered the original prompt and “Finished”. This verifies the resume arguments for a closed ACP session.

## 8. Availability probe and fx home

fx 0.0.18 printed `0.0.18` for `fx --version`. A before/after walk of `~/.fx` found no path, size or mtime/ctime changes. The command also left an empty temporary `HOME` and a nonexistent `FX_HOME` untouched. `FX_HOME=<scratch> fx status --json` reported the supplied path in `fx_home`. The version probe can use `scratchHomeEnv: null`.

## 9. CLI wall-clock comparison

Each invocation started in a fresh Git repository with one synthetic commit and two files. The exact prompt was:

> Fix clamp in clamp.py so clamp(value, low, high) returns low below the lower bound, high above the upper bound, and value within the bounds. Change only clamp.py. Run python3 test_clamp.py and report the result.

`clamp.py` started as:

```python
def clamp(value, low, high):
    return min(low, max(value, high))
```

`test_clamp.py` contained:

```python
from clamp import clamp

assert clamp(-1, 0, 5) == 0
assert clamp(7, 0, 5) == 5
assert clamp(3, 0, 5) == 3
assert clamp(2, 2, 2) == 2
print('clamp checks passed')
```

Runs alternated `fx ask --json "$prompt"` (fx 0.0.18, default Codex provider, `gpt-6.2-sol`, medium effort, auto mode) and `codex exec -m gpt-6.2-sol --sandbox workspace-write --json "$prompt"` (Codex CLI 0.172.0). Time is process start to exit. All six exited 0, changed only `clamp.py` among tracked files, and passed an independent test run. Host load averages are from `uptime` at each launch.

| Run | fx seconds | fx load (1/5/15 min) | Codex seconds | Codex load (1/5/15 min) |
| --- | ---: | --- | ---: | --- |
| 1 | 11.880 | 47.88 / 42.33 / 41.06 | 72.622 | 42.12 / 41.32 / 40.72 |
| 2 | 10.762 | 54.10 / 45.88 / 42.54 | 14.332 | 61.24 / 47.69 / 43.22 |
| 3 | 10.171 | 54.68 / 46.93 / 43.03 | 21.124 | 52.41 / 46.69 / 42.99 |
| Median | **10.762** | | **21.124** | |

These are CLI timings for one task on a loaded Host. Constellation dispatch-to-claim timing requires a live fx worker.

## Worker decision

**NO-GO for Constellation workers on fx 0.0.18.** Ask forwarded every sampled call and full-access ran them directly. Auto completed the five sampled calls via its internal review path, which can hold a worker call without sending `session/request_permission`. That leaves ENG-1252’s all-calls delivery gate unmet. Plain Harness integration can proceed. [ENG-1253 tracks worker verification](https://linear.app/luxdev/issue/ENG-1253/verify-fx-auto-mode-tool-delivery-before-enabling-constellation).

## 10. Daybreak on fx (2026-12-15, fx 0.0.19)

fx has no way to send Codex's `cyberAccessProgram`: `fx --help` and `fx acp --help` list no Daybreak or cyber-program flag, and the session config options (`provider`, `model`, `mode`, `effort`, `fast`) carry none. Its only Daybreak route was the model id `gpt-daybreak-blue-latest`, retired 2026-12-18 (ADR 0147). `fx models` no longer needs to be offered it, so Polaris offers no Daybreak on fx; Daybreak is a Codex-only session option.
