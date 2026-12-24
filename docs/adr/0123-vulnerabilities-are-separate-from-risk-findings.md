---
status: accepted (ENG-1085)
---

# Vulnerabilities are separate from Risk Findings

Amended by ADR 0146: a Constellation's Lead also dismisses the records its own Constellation's Sweeps found first.

## Context

Agents doing security work record flaws in code no change touched, the records must outlive any one
change, and they need evidence (Proved or Reasoned), coverage, and a status that a later, independent
Sweep confirms. A Risk Finding is one flagged location in a change, ranked inside that change's Risk
Summary and closed when the change is judged. Until now these flaws lived in hand-kept markdown.

## Decision

A Vulnerability is its own record, scoped to a Workspace, with status Open, Fixed or Dismissed
(GitHub code scanning's vocabulary and dismissal reasons), so SARIF and scanner output map onto it
directly. It shares the Severity names with Risk Findings but weighs impact by who can reach it. A
Risk Finding on the change that fixes a Vulnerability links to it and takes its Severity. Fixed is set
only by a later Sweep on a different Harness or Model from the fix; only the user dismisses (a Lead too, since ADR 0146).

The status rules hold in the Daemon's decider, and the events carry what it decided (`reopens`); a
fold decides no status. They fail closed where the Daemon can't know: on one Harness, a Model that is
unknown, or named only by an alias the Harness resolves, never counts as different (ENG-1099). A
merge changes a status only as a reopening would, and neither a merge nor a record lowers a Severity.
A find reopens a Fixed Vulnerability only from a Sweep started after the one that confirmed its fix.

Another Model is not enough: a worker could start a Subagent on one and have it confirm the worker's
own fix. So a fix is confirmed only by a session outside the fixer's chain of Subagent parents and
Starters (ENG-1639). Neither session may be in the other's chain, and a Subagent counts as the
session it helps, so two Subagents of one session don't confirm each other. A Fork counts as the
session it was forked from: it holds the same work, and its Starter reads as the user even when the
fixer forked itself. Two workers one Lead
started do: that is how a Loop checks a fix. A chain the Host can't follow (a missing session, a
loop, more than 8 links) confirms nothing. The decider asks this when the Sweep finishes and puts the
answer on the event (`sameChain`), since sessions come and go; an older event has none, so a record
Fixed before the rule stays Fixed on replay.

A scanner's report (SARIF, Codex Security) imports as a Sweep with no Harness (ENG-1087). It finds,
credits and reopens as any Sweep, but confirms no fix: a pattern matcher stops flagging code an
agent reshaped to evade it, and Codex Security runs on a Harness its report doesn't name, so neither
is the independent check Fixed needs. GitHub's "absent means fixed" is therefore not mirrored.

Paired Sweeps (ENG-1088) compare several agents' Sweeps of one scope. Each pair is its own
Constellation Task under the review Task, so a Constellation still runs one Attempt per Task and
every pair has its own Claim, worktree and worker slot; N Attempts on one Task would have changed
what a Task's state, Claim and review mean. The pairing is stamped on the Sweep from the graph when
it starts, so the comparison survives later edits to the graph and no agent can claim a side. What
the pairs agree on is derived by a pure function over records the feed already carries, like
`checkFix`, and is never stored or sent.

The pairs share the Workspace's one book of Vulnerabilities, so that a flaw both find is one
record with two credits. Independence is therefore a rule about reading (ENG-1102): while a review
Task runs, the Daemon serves a pair's worker the book, the graph and the Host's sessions without
what only its sibling pairs produced, from one function every agent surface asks
(`pairingVisibility`). A store per pair would have kept them apart by construction, but then a
repeat is two records someone must merge, and the merge is where agreement could be forged. The
history rule is strict on purpose: a pair's worker reads its own sessions and no other, the Lead's
included, since a Lead's Turns quote the other pair's Claims and status.

Each Vulnerability tool answers the agent in text and, beside it, Clients in a typed view
(`VulnerabilityToolView`) in the MCP result's `_meta` under `polaris/vulnerabilities`. A conversation
row reads only that view and the call's input, never the text: an agent writes titles, and a title
can name a status or carry a newline and a forged record line. The view goes in `_meta`, not
`structuredContent`, because Claude Code (2.1.333) hands `structuredContent` to the model in place of
the text, while `_meta` reaches the recorded tool result (Claude Code's `tool_use_result`, Codex's MCP
result) and not the model. A refusal carries its findings in the view too. The view's schema bounds
it (50 entries a list, 2,000 characters a text), the Daemon cuts to those bounds and says how much it
left out, and a Client treats a view past them, or none, as no answer: the row shows only the tool
and its state.

## Considered Options

- Widening Risk Finding to cover code outside a change: one record type, but the Risk Summary would
  stop meaning "what needs your eyes in this change", and its lifetime and status rules would split.
- A neutral record for every kind of defect: broader, but nothing in use needs it yet.
