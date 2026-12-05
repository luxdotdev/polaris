# Asides

An Aside (CONTEXT.md; ADR 0125) is a side conversation about one Agent Session, started with `/btw`. Capability `session.asides`: `aside.ask`, `aside.stop`, `aside.clear`, the `Aside*` events, the session snapshot's `asides` and the live `AsideDelta`.

| File | Role |
|---|---|
| `service.ts` | `Asides`: the three RPCs' behaviour, the answer's fiber, its timeout (`ASIDE_TIMEOUT`, 2 minutes) and restart recovery. |
| `rpc.ts` | `AsideRpcHandlers`, layered over the `Unsupported` defaults in `serve.ts`. |
| `answering.ts` | `AsideAnswering`: the text so far of the answer being written, per session. The Engine's session streams read it. |
| `process.ts` | `ownedChild`: a runner's process in its own process group; closing its scope sends SIGTERM, SIGKILL after `STOP_GRACE` (2 s), and waits for the leader's reaping and for the group to be empty before the scratch directory goes. |
| `reserved.ts` | `/btw` is never a Turn: the decider refuses a `StartSession`, `SendTurn`, `Steer` or `EditQueuedTurn` whose prompt is it (`ASIDE_NOT_A_TURN`; the protocol's `asideQuestionOf`, any case), and a queued Turn that is one is cancelled with that reason when the queue advances (`../engine/session.queue.ts`). |
| `runner.ts`, `live.ts`, `claude.ts` | The runner boundary and the real ones: Claude Code in print mode, Codex on a private app-server (`../inline/codex.ts`, without a schema). |
| `rules.ts` | Which Harness and Model answer, and whether `/btw` is listed. |
| `command.ts` | The `/btw` Slash Command and where it sits in a Harness's list (`../harness/CommandLists.ts`). |
| `prompt.ts`, `history.ts`, `activity.ts`, `builder.ts` | The prompt: the session's history (shared with Fork), the Aside so far, the question. |

## Rules

- **Who answers.** The session's own Harness and Model when a runner drives it (Claude Code, Codex). Otherwise the first ready Suggested Reply fallback (`fallbackCandidates`), whether or not Suggested Replies are on. With neither, `aside.ask` is refused (`no-runner`) and `/btw` isn't listed. `AsideEntry.answeredBy` records it.
- **The runner.** One process per question in a fresh `mkdtemp` directory, removed after: no tools, no MCP servers, no hooks, no settings, no saved session. It never touches the session's Harness process, and no driver is called. A session in any Session State with at least one Turn can ask, Dormant and Stopped included.
- **Invariants** (decided under the commit lock): a session has at most one open Aside; one entry is answering at a time (`AsideRefused` `answering`); an entry gets one ending event, whichever of the answer, the failure and Stop commits first.
- **Independent of Turns.** Nothing follows the session's Turns: a Turn starting or ending leaves the answer running. Only `aside.stop`, `aside.clear`, the timeout or the Daemon stopping end it.
- **Streaming.** An answering entry's committed answer is empty until its ending event, which carries the whole text. Each piece is an `AsideDelta` with its `offset` (the characters of the answer before it), live-only. Right after `Synchronized` a session stream sends the whole text so far of the entry still answering at offset 0. Clients fold with `applyAsideDelta`, so a piece sent twice around a subscribe never doubles.
- **Privacy.** Only the user's own Clients (user and device access) are sent Asides: `readsAsides` in `../engine/rpc.ts` drops `session.asides` from what an Extension, a Teammate or an agent announced, and a Teammate's feed filters them again (`../shares/feeds.ts`).
- **What the runner loads** (checked against Claude Code 2.1.333 and Codex 0.172.0 with canaries in the user config and the scratch directory). Claude Code: no tools, no `CLAUDE.md` of any scope, no auto-memory, no settings (`--setting-sources ""`, `CLAUDE_CODE_DISABLE_CLAUDE_MDS`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY`). Codex: memories off (`features.memories`, `memories.*`), no project `AGENTS.md` (`project_doc_max_bytes: 0`), no shell, MCP, plugins, goals or computer use. Two Codex limits remain: the user's global `~/.codex/AGENTS.md` still reaches the runner, and Codex still advertises its code-mode `exec`, `collaboration` and `request_user_input` tools. They are contained by the read-only sandbox, approvals `never`, refused server requests and no MCP server: asked to read a file in its own directory, it could not.
- **Ask, Stop and Clear take turns** per session. The question's commit and its runner's registration are one uninterruptible step, so a cancelled RPC can't leave an answering entry without a runner.
- **Restart.** An entry still answering when the Daemon starts has no runner: it ends as `AsideFailed` ("The Host restarted before the answer finished. Ask again."). The mark for "since the last question" is in memory, so the first question after a restart shows the whole history.
- **Idle.** No timer or watcher exists while no answer is being written; the real runners load on the first question.
- **Usage.** Not counted, as for the Suggested Reply fallback (ADR 0106): the runner writes no log the Usage index reads.
