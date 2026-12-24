---
status: proposed
amends: ADR 0085 (a Subagent's moon), ADR 0119 (the Starter budget)
---

# Polaris Subagents are Agent Sessions

## Context

A Harness's own Subagents (Claude's Agent tool, Codex's agents, OpenCode's child sessions) only run
on that Harness, and the ACP Harnesses (fx, Antigravity, Cursor, Copilot) have none. We want any
Agent Session to call a helper on any Harness and model (Gemini 4 Neon from Claude Code, Opus from
fx) for a mix of opinions or a side job, behaving like Claude's subagents: shown under the parent,
run in the background, the parent resumed with the result, and open for the user to steer. ADR 0085
says a Subagent is not an Agent Session and draws its moon in the parent's Harness hue.

## Decision

**A Subagent spawned through Polaris is a full Agent Session on its own Harness, linked to its
parent; Polaris shows it with the same rows, cards and Output tab as a Harness's Subagents.**

- **Spawning.** A dedicated Polaris MCP tool, `subagent`, with `start` (a list, so one call fans
  out), `send` and `stop`. It is agent-callable only; there is no user action to spawn one.
  `session_control` stays for independent sessions the user carries on.
- **Choosing.** The caller names a model, with an optional `effort`; Polaris picks the Harness from
  a Host preference, and the caller can override it. An unknown, missing, signed-out or exhausted
  Harness is refused with a fix line. Polaris never re-routes on its own.
- **Names.** Each Subagent is named for its model (`neon`, `neon-2`), or by the caller; `send`
  and `stop` address it by name.
- **Context and work.** It starts fresh, with only the prompt. It works in the parent's checkout,
  with an optional worktree, at a permission mode no looser than the parent's. Tightening the parent
  caps its active and Dormant Subagents in the same commit and interrupts any Turn running at a
  looser mode. Loosening the parent never raises a Subagent's mode. If the Subagent's Harness cannot
  enforce the capped mode, it cannot run again until the user selects a supported mode within the
  cap. A Subagent cannot be handed off to a terminal, where Polaris cannot enforce the cap. It gets
  the Polaris MCP without `subagent` (depth 1). It is never part of a Constellation.
  The Daemon refuses a Subagent's Agent Session starts and forks even with a remembered Grant.
- **No Grant and no budget.** Spawning needs no Grant (unlike `session_control start`, ADR 0119),
  and Subagents count against no Starter limit. The parent's Turn asked for them and the
  permission cap bounds them, as with Claude's Agent tool.
- **Results.** Background by default. A finished Subagent's report waits for the parent's Turn
  boundary on every Harness, never steering into a live Turn, and is then delivered in a
  Polaris-authored Turn (batched per ADR 0131) that folds away as "N subagents reported". The
  report is the Subagent's final message, capped near 16,000 characters, with a `read_history`
  pointer past that. It notes any messages the user sent the Subagent. `background: false` blocks
  the call for up to about 45 minutes (under Codex's one-hour tool timeout), then hands off to
  background delivery.
- **Approvals.** A Subagent's Approvals show in the parent's conversation, tagged with the
  Subagent, and put the parent in Needs You. Push and Live Activity also show the parent, but an
  Approval is identified and answered by its owning session ID and request ID. The Host feed's
  `approvalSessionId` is display-only. Owner Clients that don't announce
  `session.polaris-subagents` see the child as a standalone session with its own Approvals, never
  the child's Approvals under the parent. This fallback applies to snapshots, replay and live events;
  it doesn't expose children or their requests to Teammates, Extensions or agents.
- **The user.** The user can open a Subagent and message or stop it. It is left out of session
  lists and reached through its parent.
- **Lifetime.** Interrupting the parent's Turn leaves Subagents running; archiving or removing
  the parent ends them. A Subagent is stopped on its own, by the parent's agent or the user.
  A finished Subagent stays Dormant, open to `send`, while its parent exists.
- **Moon.** A Polaris Subagent's moon is drawn in its own Harness's hue, not the parent's, so the
  mix of models shows at a glance. Harness Subagents keep the parent's hue.

## Considered options

- **A headless run with only a transcript.** Lighter, but resuming it, steering it, routing its
  Approvals and showing it live would each need machinery that Agent Sessions already have.
- **Reusing `session_control`.** One overloaded description, a Grant on first use, and the
  five-session budget, none of which fit an in-Turn helper.
- **Steering results into the live Turn.** Only Claude, Codex and OpenCode can steer, so the parent
  would behave differently on each Harness.

## Consequences

- The Subagent kinds differ underneath: a Harness Subagent lives in its parent's event log, a
  Polaris Subagent in its own. Clients merge the two into one roster.
- Spawning without a Grant is a Daemon change that is sensitive to security. Building it needs a
  security loop on the `subagent` tool, the permission cap and Approval routing.
- On the Mobile App (ENG-1427) a Polaris Subagent's row opens its own thread, where the composer
  messages it, and stops it by interrupting its session. A Harness Subagent stops with `StopSubagent`,
  which a Linked Device may send, where the Host and Harness can stop one. A Teammate gets neither.
