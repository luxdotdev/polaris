# Schedules

A Schedule is a saved message the Daemon sends at a set time, once or on a repeating rule
(CONTEXT.md: Schedule; ADR 0145; ENG-1512). The Daemon serves `schedules.*` from the live
scheduler here and announces the `schedules` capability; `schedules.readTime` is served by N1's
live time reader.

The wire contract is `packages/protocol/src/schedules.ts`: the `Schedule`, its events, the
`schedules.*` RPCs, the refusals behind `E-SCHEDULE-TIME`, `-TOO-OFTEN`, `-LIMIT` and `-UNKNOWN`
(`SCHEDULE_ERROR_CODES`), and the Host Settings `schedules.agentLimit` and `schedules.timeReader`.

## What is here

| File | What |
| --- | --- |
| `service.ts` | `Schedules`: create, change, pause, resume, cancel, run now and list. Each call names its caller (`Actor`), who becomes a new Schedule's creator and decides what the caller may see, and each change takes the caller's `commandId`. `Schedules.layerUnavailable` answers `Unsupported`. |
| `live.ts` | `SchedulesLive`, the Daemon's layer: changes committed as Schedule events under one write gate, firing, and the follower that re-arms the timer on every Schedule event and on start. |
| `fold.ts` | The read model's fold of the Schedule events (`model.schedules`); the events carry `nextFiringAt`, so the fold never reads a rule. |
| `rows.ts` | The `schedules` projection table (migration `0018_schedules`) and the book `loadModel` rebuilds from it. |
| `time.ts` | A rule's times with Effect `Cron` in the Schedule's IANA zone: the next firing, missed occurrences, and the checks behind `E-SCHEDULE-TIME` and `E-SCHEDULE-TOO-OFTEN` (wall-clock gaps, read in UTC). |
| `due.ts` | What is due at a wake: the latest missed occurrence fires once inside grace, earlier ones collapse into its `missed` count, and the 5-minute floor after the last automatic firing is kept in elapsed time (Temporal `Instant`s), so a DST change can't fire twice a minute apart. |
| `timer.ts` | The one sleeping fiber for the earliest due time; none when nothing is due, so an idle Daemon with no Schedules never wakes. A sleep is capped at 10 minutes so a Host that slept is noticed (ADR 0145 says why there is no wake signal). |
| `firing.ts` | One firing: overlap and target checks, the start or follow-up Turn through `Engine.dispatch` with Starter `Schedule` and the checks again inside its commit (`admit`), and the events its outcome commits (`ScheduleFired`, `ScheduleSkipped`, `ScheduleFailed`, `SchedulePaused`). Command ids are per occurrence (`schedule:` receipts, reserved), so a restart never fires one twice; a New Worktree's branch carries a digest of it. |
| `handoff.ts` | A firing between its Turn's admission and its outcome: `ScheduleHandedOff`, settling a pending handoff from the Engine's delivery receipts (`engine/scheduleDelivery.ts`) and the Turn, and the first pass after a restart: fired, `interrupted`, or sent once more inside grace. |
| `policy.ts` | `ScheduleAuthorityPolicy`, the seam the scheduler asks: `layer` is D2's Grant policy (`authority.ts`); `layerDefault` serves the user alone and refuses every agent. |
| `authority.ts` | D2's Grant policy: admit, authorize, visibility, the fire-time check and the agent limit. |
| `timeReader.ts` | `ScheduleTimeReader`: words, a zone and now in; a rule with its reading, or `Unreadable`, out. |
| `timeReader/` | The live reader, `scheduleTimeReaderLive()`: common words in code, the rest by one small model with Suggested Reply's fallbacks (see its README). `scheduleHandlersLive` in `rpc.ts` serves it; `transport/serve.ts` mounts that. |
| `rpc.ts` | `ScheduleRpcHandlers` serves `schedules.*` from the two services; `transport/serve.ts` mounts it over `SchedulesLive`. |
| `eventTags.ts` | The Schedule event tags, for the store's exhaustive maps. |
| `testing.ts` | `schedulesTest(options)` and `scheduleTimeReaderTest(readings)`: in-memory layers for other modules' tests; `command()` mints a caller command id. |
| `live.testing.ts` | The live scheduler over a real Engine, fake Harnesses and a `TestClock`, for its tests. |

## Firing

- A NewSession Schedule starts an Agent Session with its saved start options and Starter
  `Schedule`; it spends the running budget its maker's chain's Schedules share, not the maker's
  own start budget. If any session the Schedule
  started is still Working, the occurrence is skipped as `overlap`.
- Before a firing is sent and again inside the Engine commit that starts or queues its Turn, the
  scheduler checks the Schedule is unchanged (and, for the rule's own firing, still due), the
  overlap, the target, the authority policy and the running limit. A firing that loses to an edit
  records nothing and the timer re-derives it; "run now" retries with the edited Schedule.
- An OwnSession Schedule sends a Turn into its creator's session: queued behind a Turn in flight,
  waking a Dormant session. An archived or deleted session fails the firing and pauses it. An
  agent's Schedule is refused (`revoked`) once its session's permission mode is wider than the
  one it was made in; the Engine checks a queued Turn again before it starts
  (`engine/queueAccess.ts`), and drops one whose Schedule was cancelled.
- A firing is pending from its Turn's admission (`ScheduleHandedOff`) until the prompt is sent
  (`ScheduleFired`) or it fails to start; a pending handoff blocks the next occurrence. After a
  restart one known unsent is sent once more inside grace, and one the Harness began opening is
  `interrupted` (ADR 0145).
- Three consecutive failed or refused firings pause an active Schedule (`failures`). A one-off is
  done after it fires. "Run now" skips the overlap check and never moves the next firing.
- Removing a Workspace cancels its Schedules: the scheduler commits `ScheduleCancelled` for each
  after `WorkspaceRemoved`, and again at start for any a crash left behind.
- Resuming a rule with no time left (past its end, or a cron that never matches again) is refused
  with `ScheduleTimeInvalid`, so an active Schedule always has a next firing. An edit of an active
  Schedule is refused the same way when nothing is left past the 5-minute floor after its last
  firing, and an edit that reopens a done Schedule is held to the agent limit.
- `authority.ts` decides who acts. Outside a Schedule's maker's Starter chain, even with the
  `schedule` Grant at Workspace scope, an agent may only pause or cancel it; change, resume and
  run now are the maker's chain's or the user's (`FOREIGN_CHAIN_REFUSAL`). A Schedule the user
  paused is resumed or run only by the user, and paused Schedules count against the agent limit.
  A firing's sessions carry the maker's chain (`Starter.Schedule.chain`) and share one running
  budget per chain. `withheld.ts` refuses a pair of running paired Sweeps and an Inspector.
- One Schedule the pass can't evaluate is paused `invalid` (`live.ts`); a pass that fails anyway
  backs off 30 seconds (`timer.ts`). An edit that reopens a done Schedule starts its failures over.
- A caller's command id is kept as a `schedules:` receipt: a repeat, even after a restart,
  replays it, so a create, change, pause, resume, cancel or run now happens once.

## Clients

Schedule events go on the Host stream to Clients that announce `schedules`, and the Host snapshot
carries them as `schedules` (`HostStreamItem.Snapshot` in `packages/protocol/src/rpc.ts`, filled
in `engine/streams.ts`). Only the user's own Clients get them there (`hostFeedCapabilities` in
`engine/rpc.ts`); Extensions, Teammates and agents ask `schedules.list`, which shows what they
may see.

## Checks

`time.test.ts`, `live.test.ts`, `handoff.test.ts` (restarts at both handoff boundaries) and `hostFeed.test.ts` here; the `schedules` module in
`packages/spec/polaris.qnt`; and `verification/schedules.model.slow.test.ts`, which drives the
real scheduler through random time jumps, refusals, pauses, run-now retries and restarts.

## Who owns what next

| Task | Owns |
| --- | --- |
| N1 | The time reader: the live `ScheduleTimeReader` layer, its prompt, and `schedules.timeReader` with its fallbacks. |
| M1 | `mcp/tools`: the `schedules` and `schedule` tools over the `Schedules` service, each passing a stable command id. |
| U1, U2 | The Desktop App and `packages/client`. |
