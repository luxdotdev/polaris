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

## Considered Options

- Widening Risk Finding to cover code outside a change: one record type, but the Risk Summary would
  stop meaning "what needs your eyes in this change", and its lifetime and status rules would split.
- A neutral record for every kind of defect: broader, but nothing in use needs it yet.
