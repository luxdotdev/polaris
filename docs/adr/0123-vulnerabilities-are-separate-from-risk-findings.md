---
status: accepted (ENG-1085)
---

# Vulnerabilities are separate from Risk Findings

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
only by a later Sweep on a different Harness or Model from the fix; only the user dismisses.

The status rules hold in the Daemon's decider, and the events carry what it decided (`reopens`); a
fold decides no status. They fail closed where the Daemon can't know: on one Harness, a Model that is
unknown, or named only by an alias the Harness resolves, never counts as different (ENG-1099). A
merge changes a status only as a reopening would, and neither a merge nor a record lowers a Severity.
A find reopens a Fixed Vulnerability only from a Sweep started after the one that confirmed its fix.

A scanner's report (SARIF, Codex Security) imports as a Sweep with no Harness (ENG-1087). It finds,
credits and reopens as any Sweep, but confirms no fix: a pattern matcher stops flagging code an
agent reshaped to evade it, and Codex Security runs on a Harness its report doesn't name, so neither
is the independent check Fixed needs. GitHub's "absent means fixed" is therefore not mirrored.

## Considered Options

- Widening Risk Finding to cover code outside a change: one record type, but the Risk Summary would
  stop meaning "what needs your eyes in this change", and its lifetime and status rules would split.
- A neutral record for every kind of defect: broader, but nothing in use needs it yet.
