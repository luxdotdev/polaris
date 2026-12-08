---
status: accepted (ENG-1295)
---

# Constellation seats hold and resume on Plan Limits

## Context

A paired Sweep could dispatch to a Model whose plan had already reached a limit. If its Harness then stopped a Turn, the Attempt could hold a Host slot without making progress, or settle failed and leave the Lead to dispatch it again. A Navigator and its Lead also inherited the same Harness and Model, so one limit could strand both.

## Decision

- Before provisioning any worktree or Agent Session for a paired dispatch, check every pair being dispatched against the Host's latest cached Plan Limits. A reached window refuses the entire dispatch and names the Task, Harness, Model, window and known reset. It does not queue a dispatch or spend a slot. The Lead can dispatch again when the limit clears. A warning, expired window, unrelated provider or Model, or missing reading does not refuse work.
- Use Harness and Usage source readings from the Usage index (ADR 0128). Use the same provider and Model-scope matching as the composer. An account-keyed reading cannot prove the selected seat uses that account; do not use it to refuse dispatch or infer a reset. Prefer the Harness's own reset hint over the cached windows. Without a hint, use the last applicable reached window's reset, or no reset if any of those windows has an unknown reset. Transient provider overload remains a failure, not a usage hold.
- When a running seat stops at a usage limit, the Session machine ends the Turn Interrupted and records Limited with its reset. The pair's Attempt stays Working and assigned; its worktree, log and Sweep stay where they are. A quiescent worker releases its Host slot. Background work that is still running counts against the Host until it ends. No sibling is stopped, no new Attempt is created and no retry budget is spent.
- One timer per eligible Limited Session dispatches the ordinary Continue command for the same Turn at the known reset, with the existing 30-second grace. Leads and Navigators of active Constellations and current Working Attempts opt in by role; other sessions keep the user's Resume at reset preference. A worker goes back through its Host's FIFO slot admission. The command checks the same Turn, reset and eligibility again after admission, so a stopped, replaced or otherwise ineligible seat is not restarted. If the reset is unknown, no timer runs; the user can Continue when capacity returns. A Daemon restart derives the timers from the log, refreshing them after local and remote worker admissions are restored. No polling is added.
- Keep the caller as the Navigator (ADR 0124). Choose a different selection for the fresh Lead: first a ready, compatible Harness from the Host's availability cache, then a different non-gated Model listed by the caller's Harness. Keep the original selection if no supported alternative is known. A different Model on the same account can still share a plan-wide limit. The Host Setting `constellation.navigatorLead` overrides this default, and a `start.settings.navigatorLead` value overrides the Host; explicit null in `start.settings` selects automatically. Neither setting changes an existing Agent Session's Model or permission mode.

## Consequences

The Attempt and Session State remain separate: Limited is a Session State, not an Attempt settlement or a dependency block. The wire already carries Limited and its reset; the only new optional field is the Navigator Lead selection. Hosts that cannot attribute an external account's readings rely on the live Harness to report a limit rather than guessing. The Quint scenario covers the same Interrupted → Continue transition; fake-clock Engine tests cover scheduling and Host admission.
