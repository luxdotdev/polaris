# Schedules

A Schedule is a saved message the Daemon sends at a set time, once or on a repeating rule
(CONTEXT.md: Schedule; ADR 0145; ENG-1512). This folder holds the contract the rest of the
Daemon builds against. The scheduler itself is not here yet: every `schedules.*` RPC answers
`Unsupported` and the Daemon does not announce the `schedules` capability.

The wire contract is `packages/protocol/src/schedules.ts`: the `Schedule`, its events, the
`schedules.*` RPCs, the refusals behind `E-SCHEDULE-TIME`, `-TOO-OFTEN`, `-LIMIT` and `-UNKNOWN`
(`SCHEDULE_ERROR_CODES`), and the Host Settings `schedules.agentLimit` and `schedules.timeReader`.

## What is here

| File | What |
| --- | --- |
| `service.ts` | `Schedules`: create, change, pause, resume, cancel, run now and list. Each call names its caller (`Actor`), who becomes a new Schedule's creator and decides what the caller may see. `Schedules.layerUnavailable` is the Daemon's layer until the scheduler exists. |
| `timeReader.ts` | `ScheduleTimeReader`: words, a zone and now in; a rule with its reading, or `Unreadable`, out. `ScheduleTimeReader.layerUnavailable` is the Daemon's layer until the reader exists. |
| `timeReader/` | The live reader, `scheduleTimeReaderLive()`: common words in code, the rest by one small model with Suggested Reply's fallbacks (see its README). Not mounted yet. |
| `rpc.ts` | `ScheduleRpcHandlers` serves `schedules.*` from the two services. `scheduleDefaults` is those handlers over the unavailable layers; `transport/defaults/features.ts` mounts it. |
| `testing.ts` | `schedulesTest(options)` and `scheduleTimeReaderTest(readings)`: in-memory layers for other modules' tests. |
| `unfolded.ts` | One no-op entry per Schedule event for the store's exhaustive maps (`store/model.ts`, `projection.ts`, `eventStreams.ts`, `eventCapability.ts`). The fold replaces the first two. |

## The in-memory layers

`schedulesTest` keeps one book per layer. It gives what the contract promises and nothing more:

- A create with an id it already holds returns that Schedule unchanged. Short ids count up from
  `s1`; `sequence` rises with every change.
- `nextFiringAt` is the one-off's instant, or the cron's next match in the Schedule's zone after
  `options.now` (`TEST_NOW` by default). A paused Schedule has none.
- An agent session sees only the Schedules it made; the user sees all. An unknown id and another
  agent's Schedule are both `ScheduleUnknown`.
- `options.agentLimit` caps one agent session's active Schedules (`ScheduleLimit`); the user's
  are never counted. `options.refuse` stands in for the time checks and can return
  `ScheduleTimeInvalid` or `ScheduleTooOften`.
- `runNow` records a manual `Fired` firing and starts nothing.

It has no timer, no event log, no grace period, no Grant policy and no Starter chain beyond the
calling session. Tests of those belong with the code that owns them.

## Who owns what next

| Task | Owns |
| --- | --- |
| D1 | This folder's scheduler: the fold of the Schedule events in the store, the sleeping-fiber timer, firing, missed and overlapping times, and the live `Schedules` layer. Also `packages/spec` and announcing the `schedules` capability. |
| D2 | Grant policy and caps: the `schedule` Grant in `engine/sessionGrantPolicy.ts` and `engine/sessionGrants.ts`, frozen authority and its check at fire time, the Starter limit, and `schedules.agentLimit`. |
| N1 | The time reader: the live `ScheduleTimeReader` layer, its prompt, and `schedules.timeReader` with its fallbacks. |
| M1 | `mcp/tools`: the `schedules` and `schedule` tools over the `Schedules` service. |
| U1, U2 | The Desktop App and `packages/client`. |

When D1 and N1 land their layers, mount `ScheduleRpcHandlers` over them in
`transport/serve.ts`, add `schedules` to `daemonCapabilities`, and drop `scheduleServed` from
`transport/rpcCapabilities.test.ts`.
