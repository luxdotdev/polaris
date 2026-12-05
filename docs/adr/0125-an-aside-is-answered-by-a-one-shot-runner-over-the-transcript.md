---
status: accepted (ENG-1201)
---

# An Aside is answered by a one-shot runner over the transcript

## Context

An Aside (`/btw`) must answer while its Agent Session is mid-Turn, without interrupting the
Turn or adding to the conversation the Harness sees. Fork can't serve it: it refuses a Turn in
flight and replays only finished Turns (`engine/fork.ts`). Claude Code and Codex can fork a live
native session, which keeps the exact context and prompt cache, but no driver does yet, and
OpenCode and the ACP Harnesses (Cursor, Antigravity, Copilot) offer nothing like it.

## Decision

An Aside is answered by a one-shot runner, like the Suggested Reply runners in `inline/`: a
separate process with tools off and no saved session, on the session's Harness and Model. Its
prompt is built from the event log by the history builder Fork uses, tuned for an Aside: the
Turn in flight first (text and one-line Tool Call summaries), then earlier Turns newest first,
then the Aside's own questions and answers. It streams, has its own Stop and timeout, and is
never cancelled by the parent's Turns. A Harness without a runner uses the Suggested Reply
fallback Harness; with none, `/btw` isn't listed.

Asides are events in the session's log, so they reach every Client and survive restarts, but
no driver ever sends them to the Harness. Only the user's explicit "bring into session", which
fills the composer, carries an Aside into the conversation.

## Consequences

- It works the same mid-Turn, Idle or Stopped, on every Harness, and never touches the live
  Harness process.
- The answer sees a summary, not the Harness's full context: tool results are cut to one line
  and old Turns drop out under the budget. A native fork per Harness (ENG-1203) can replace
  the runner behind the same commands.
- The working Turn's unfinished message and tool calls are in the prompt too. They aren't
  events yet, so the live hub keeps each session's in-flight output in memory until the item
  completes or the Turn ends: a bounded cost paid on every text delta, Aside or not.
- Stop, Clear, the timeout and a 30-second silence deadline record the entry's ending at once;
  the runner's process is ended behind the event, so it can outlive the entry by the kill grace.
- Each question re-sends the history uncached. That cost is not in Usage, as for the Suggested
  Reply fallback (ADR 0106): a runner with no saved session writes none of the logs the Usage
  index reads.
- Asides are the owner's: only the user's own Clients (user and device access) are sent them.
  An Extension, a Teammate or an agent gets no Aside event, snapshot or delta.
- Aside text is in the event log like every other event, so an agent can read it only through
  Developer Mode's raw database access (Daemon Sources, ENG-714), which the owner opts into.
- A prompt that starts with `/btw` is never a Turn: the Daemon refuses a `StartSession`,
  `SendTurn`, `Steer` or `EditQueuedTurn` that carries one at decide time, whichever Client sent
  it, so the question can't reach the session's Harness. The match is the protocol's
  `asideQuestionOf`, in any case. A `/btw` already waiting in a queue is cancelled with the same
  refusal when the queue advances, instead of starting.
- The Codex runner is contained, not tool-less (checked against Codex 0.172.0). Its memories and
  the project's `AGENTS.md` are switched off, but the user's own global `~/.codex/AGENTS.md` still
  reaches it, and Codex still advertises its code-mode `exec`, `collaboration` and
  `request_user_input` tools, which no thread configuration removes. They are contained by the
  read-only sandbox, approvals `never`, every server request refused and no MCP server: asked to
  read a file in its own directory, the runner could not. Claude Code's runner has no tools and
  loads no `CLAUDE.md`, memory or settings.
