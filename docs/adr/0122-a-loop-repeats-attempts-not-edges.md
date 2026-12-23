---
status: accepted (ENG-1089)
---

# A Loop repeats Attempts, not edges

## Context

Much work runs as do → check → fix until a check passes: security review until nothing serious is
left, lint or code quality until clean. Leads have been dispatching each round by hand as new Tasks,
carrying IDs forward in prose. A Constellation
is a directed acyclic graph, and the Quint spec, the model-based tests and the rail list all assume
it; a back-edge from re-check to review would break every one of them.

## Decision

A Loop is a Parent with an exit condition and a Round cap. Each Round gives the Loop's children new
Attempts; the graph's edges never change and never point backwards. The exit condition is generic but
deterministic, a check the Daemon runs itself after each Round and never a judgement: a command
that exits 0, a count reaching a bound (no open Vulnerability at High or above), or the checks on
the Round's Claims. The Lead may end the Loop early, and the Lead or the user may raise the cap or
tighten a count condition for the checks still to come (ENG-1255). It is never loosened: a Loop that exits always met at
least the bar it was planned with, and a looser one is a new Loop. Fix Tasks the Lead maps inside a Loop
belong to one Round.

## Considered Options

- A cyclic edge in the graph: the most literal picture, but it breaks acyclicity everywhere.
- The Lead re-mapping a fresh set of Tasks per round (today's practice): no new concept, but
  rounds aren't related, the exit isn't checked by anyone but the Lead, and the history is scattered.

## Consequences

- A Task's state still follows its latest Attempt; earlier Rounds stay readable through their
  Attempts, which is what the Round stepper shows.
- The return line drawn in the rail list is presentation only; nothing in the event log is a cycle.
- The spec gains a Round counter on Parents, not a change to the graph's shape.
