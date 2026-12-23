---
status: accepted (ENG-1512)
---

# Schedules are folded from the log and fire from a sleeping fiber

## Context

Users want an agent to start work while they are away: a message sent at a set time, once or on
a repeating rule. Agents want the same thing for themselves ("check the deploy in two hours").
Each Harness has its own scheduling tools (Claude Code's `CronCreate` and `ScheduleWakeup`), but
they live inside one Harness process, end with it, and are invisible to the user.

A Schedule has to fire with no Client open, survive a Daemon restart, and cost nothing while it
waits: the Daemon must stay idle on a Raspberry Pi. It also acts later, when no Turn is in
flight, and a Grant Approval needs a Turn in flight (ADR 0119). So nothing can be asked at fire
time.

We weighed:

- **A timer table** (a row per pending firing, polled or loaded on start) against **timers
  derived from the event log**. A table is a second source of truth beside the log, and it can
  disagree with it after a crash.
- **Waking the machine** for a firing against **catching up on wake**. Waking needs a privileged
  helper on every platform and surprises people on battery.
- **Deciding authority at fire time** against **freezing it at creation**. Deciding at fire time
  needs an Approval with no Turn to hang it on.
- **Replaying every missed time** against **firing once**. Replay after a week asleep would start
  seven sessions at once.
- **Reading plain words at fire time** against **reading them once**. A model at fire time makes
  a firing depend on a Harness being ready, and could read the same words differently each time.

## Decision

- **The Daemon owns Schedules.** A Schedule is a saved message, a time rule and a target, kept on
  the Host whose Daemon fires it. The rule is a one-off instant or a 5-field cron, with an IANA
  time zone so "Sunday noon" follows daylight saving; events stay UTC. A repeating rule fires at
  most every 5 minutes. The target is a new Agent Session started with the saved start options,
  or a Turn into the Agent Session whose agent made the Schedule. A firing is an ordinary Turn.
- **State is folded from the event log.** `ScheduleCreated`, `ScheduleChanged`, `SchedulePaused`,
  `ScheduleResumed`, `ScheduleCancelled`, `ScheduleHandedOff`, `ScheduleFired`, `ScheduleSkipped`
  and `ScheduleFailed` are Host-stream events. Each one that moves the next firing carries the new time, so the fold
  never evaluates a rule and gives the same answer on every replay.
- **The timer is a sleeping fiber derived from the log.** One fiber sleeps until the earliest
  next firing, and none exists when nothing is due. Schedule events re-derive it; a Daemon
  restart re-arms it from the folded state. This is the pattern of Resume at reset
  (`apps/daemon/src/engine/limitResume.ts`, ADR 0130). There is no timer table and no polling.
  One sleep lasts at most 10 minutes. Bun's timers run on the monotonic clock, which stops while
  a Mac or Linux machine is suspended, and the Daemon has no portable wake or clock-change
  signal: no Electron `powerMonitor`, and IOKit or logind would need native bindings on each
  platform. Without the cap, a laptop that slept through a time would notice it only after its
  whole sleep had passed again on the monotonic clock, past any grace period. With it, a missed
  time is noticed at most 10 minutes after waking. That costs one wake every 10 minutes while a
  Schedule is armed, and none while nothing is due.
- **Nothing wakes a sleeping machine.** A time that passes while the Host is asleep or its Daemon
  is down is noticed when the Daemon next runs.
- **A missed time fires once, within its grace period.** The grace period defaults to one hour
  for a repeating rule and is unlimited for a one-off. Several missed times collapse into one
  firing. A time past its grace period is skipped and reported, never replayed.
- **A firing that can't run is recorded.** If a session the Schedule started is still Working, the
  occurrence is skipped. This is read from the sessions' Starter, not the last outcome, so a skip in
  between doesn't hide one. Three firings in a row that fail to start or are refused pause the
  Schedule and notify the user. A Schedule whose own-session target was archived or deleted is
  paused and the user notified.
- **Authority is frozen at creation.** `schedule` is a Grant kind beside `start`, `turn` and
  `settings`, remembered per session or Workspace. An agent's Schedule records its creator, the
  creator's Starter chain, and the creator's Grants and permission mode as they stood. A firing
  never exceeds them, and is refused at fire time if they were revoked since. An own-session
  firing is also refused (`revoked`) once that session's permission mode is wider than the mode
  frozen at creation. This is checked at fire time, and again when the Engine would start its
  queued Turn. A queued Turn whose Schedule was cancelled never starts either. Remembered Grants
  are read live, and there is no per-Turn mode ceiling. Approvals a firing runs into pend and
  notify as in any Turn; a Schedule gets no pre-approved rules.
- **A firing is decided inside the Engine's commit.** The checks that stop a firing (the Schedule
  unchanged and still due, overlap, its target, its authority, and its free running slot) run
  again inside the commit that starts or queues its Turn. So a cancel, an edit or a concurrent
  "run now" can't slip in between, and two runs can't both take the last slot. A firing that loses
  to an edit is not recorded; the timer re-derives it. Grant Approvals are asked before, outside
  the commit. A New Worktree's branch carries a digest of the firing's command id, so only a retry
  of the same firing reuses it.
- **One firing, one id.** An automatic firing is identified by the Schedule id and the occurrence
  instant; a manual firing by the caller's command id, in a separate receipt namespace. Two
  requests in the same millisecond are distinct; replaying either request is not a new firing.
  The Engine commits the receipt, the started or queued Turn, and `ScheduleHandedOff` together.
  The handoff records the firing id, session and Turn ids, admitted message and concrete placement
  (null for a Turn into the existing session). Every outcome names the same id as the pending
  entry it settles. A duplicate dispatch with no new Turn is not evidence of delivery.
  Deleting a Schedule or removing its Workspace commits `ScheduleCancelled` with the ids still
  pending, clearing them as cancelled. A later receipt cannot settle them a second time or
  recreate the Schedule. Deleting the Schedule does not stop its sessions or change their Starter.
- **A restart never re-sends an admitted firing.** Restart recovery never continues a standalone
  Turn (ADR 0004). A delivered receipt is written only when the Harness accepted the prompt;
  a matching start reported by the Harness or a completed Turn is also evidence of delivery.
  Codex's reported start is not: a Turn typed in its TUI can be reported under the one being sent.
  Admission's `TurnStarted` alone is not: it can precede both Worktree creation and Harness open.
  The scheduler records `Fired` on positive evidence. Without that evidence a committed failed
  start or cancellation records a failure. Otherwise it records `Failed{interrupted}`, which
  neither counts toward nor resets consecutive failures. An opening receipt does not prove a
  send. Recovery never dispatches a replacement, guesses a Worktree, or rereads the Schedule's
  message to send it. The missed-time grace applies only to occurrences not admitted yet.
- **An edit keeps an active Schedule's promises.** Edit and resume apply the 5-minute elapsed
  floor after a pending automatic firing as well as a settled one. Settlement normalizes the
  next time and state together: an active Schedule has a next firing or a pending firing.
  An edit that makes a done Schedule active again counts against the agent limit, as a resume
  does, and starts its failure count over. A manual firing never advances the rule.
- **A Schedule is a Starter that keeps its maker's identity.** A firing's `Schedule` Starter
  carries its maker's Starter chain, so the sessions it starts belong to that chain for Grants,
  visibility, the agent limit and the Subagent refusal; a Subagent makes no NewSession Schedule.
  All the Schedules one chain made share one running-session budget, the Starter limit (each chain
  session's own start limit caps it), apart from the maker's own start budget. A session a
  Schedule started has no start budget of its own: its starts spend its maker's chain's, so a
  chain runs at most its start budget plus its Schedules' one. A firing is refused once its maker is archived or a Subagent, or
  runs in a mode below the one the Schedule would start in.
- **Only the maker's chain or the user sends a Schedule's message.** An agent sees only the
  Schedules its Starter chain made, unless it holds the `schedule` Grant at Workspace scope. Even
  then, outside the maker's chain it may only pause or cancel, own-session and new-session
  Schedules alike; change, resume and run now are refused (`E-NOT-GRANTED`). An own-session
  Schedule sends Turns into one session, so within the chain too only that session changes,
  resumes or runs it; the others pause or cancel. Pausing and cancelling
  only narrow a Schedule, so they don't need the maker's Grants or mode, except as the next point says. A Schedule the user paused
  is resumed or run only by the user, also when it was already paused for another reason. Change,
  resume and run now check the caller again inside their commit, so a pause made while an
  Approval waits still holds. Agents may hold at most 10 Schedules that aren't done
  (active or paused) per Starter chain, a Host Setting (`schedules.agentLimit`); the user's own are
  not counted. A pair of running paired Sweeps and an Inspector are refused every Schedule action
  but pause and cancel on the Daemon socket too, not just in the MCP catalog.
- **An agent can't replace a Schedule the user paused without asking.** Cancelling it and creating
  the same one again, or changing another Schedule into it, would undo the pause (V-508, ENG-1579). So any agent's cancel of a Schedule the
  user paused, and, while one stands, any create by a session that shares a Starter chain session
  with it, and any change such a session makes to another Schedule's message, rule, zone or target, or
  that reopens a done one, opens a Grant Approval even when the `schedule` Grant is remembered. That Approval can
  only be allowed once. The commit reads the pause again: one made after the Approval was asked, or
  after the remembered Grant let the call through, asks again. The rule covers every such create and change
  rather than an equal one, because a reworded message would slip past a comparison. A create in another
  chain asks no more than before. Neither does an edit of only the grace period or an active
  Schedule's end, a change to the paused Schedule itself, which stays paused, or resuming or running
  another Schedule the user didn't pause.
- **One bad Schedule never stops the others.** The protocol bounds every input: a grace period of
  at most a year and a day, a message of 20,000 characters, an id of 256 that can't look like a
  short id (`s12`), a Worktree path of 4,096, and a Worktree base that git reads as a ref name,
  never an option (no leading `-`; it reaches git after `--`). The timer's pass evaluates each Schedule
  on its own: one it can't evaluate (a row from before the bounds) is paused `invalid`, and a pass
  that fails anyway backs off 30 seconds instead of spinning. A ref shaped like a short id names
  only the Schedule numbered with it.
- **Plain words are read once.** In the Desktop App the user types "every sunday at noon"; a
  small model turns it into a rule, shown back before saving. Only the user's own Clients may ask,
  and at most two reads run at once. Only the rule is stored and no
  model is asked at fire time. The model has its own Host Setting (`schedules.timeReader`) with
  the same automatic fallbacks as Suggested Reply (ADR 0106).

## Consequences

- An idle Daemon with Schedules holds one sleeping fiber; the `idle` bench scenario has to show
  that it costs nothing measurable (`POLARIS_BENCH_SCHEDULE=1` arms one a year out).
- A Host that restarts while sending a firing reports it `interrupted`, and the user checks the
  session; the Daemon never sends it twice to be sure.
- A laptop that sleeps through a firing runs it late or not at all. The Schedule's last firing
  says which, and how many times were missed.
- Revoking a Grant stops an agent's Schedules at their next firing, not at once; the failed
  firings pause them after three.
- Changing the time zone database can move a repeating rule's wall-clock time only at the next
  event that recomputes it, because the next firing is stored, not derived.
- Harness-native scheduling tools are left alone. The Polaris MCP's `schedule` tool is the one
  agents are steered to, because its Schedules are visible, survive the Harness and can be
  cancelled by the user.
- Capability `schedules` gates the RPCs, the events and the `Schedule` Starter. A Client that did
  not announce it is sent none of the events and reads the Starter as the user, or a firing's
  `Schedule` actor as a Client.
- The Host stream carries Schedules for the user's own Clients only (the Desktop App, the Mobile
  App, Linked Devices): its Snapshot's `schedules` holds every Schedule on the Host, and the
  Schedule events follow. An Extension, a Teammate or an agent is sent neither, whatever its
  Grant; an agent reads its own through `schedules.list`, which shows only those it may see.
- Event triggers, the Remote catalog and Mobile App parity are not part of this decision.
