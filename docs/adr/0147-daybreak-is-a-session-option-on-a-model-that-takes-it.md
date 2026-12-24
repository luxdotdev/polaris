---
status: accepted (ENG-1648, ENG-1649, ENG-1654)
---

# Daybreak is a session option on a Model that takes it

Amends the gated-Model design of ENG-1084: Daybreak no longer gates a Model id.

## Context

Polaris reached Codex's Daybreak Blue through a Model id, `gpt-daybreak-blue-latest`. The
Daemon keyed everything on it: the program a Turn requests, the account's access (read from
that id's `model/list` row), the `gate: "daybreak"` on its `Model`, and the Sweep pairs pinned
to `daybreak-blue`.

OpenAI retires `gpt-daybreak-blue-latest` and `gpt-daybreak-red-latest` on 2026-12-18.
Daybreak stays, as a program a Turn requests on an ordinary Model: `turn/start` with
`cyberAccessProgram: "daybreakBlue"`, on a Model whose `model/list` row lists it in
`availableAccessPrograms.cyber` and reports `daybreakAvailability: "available"`.

## Decided by the user (2026-12-15)

1. Daybreak is a per-session option on any Model that takes it. There is no bridge alias.
2. Sweeps default to `gpt-6-sol` with Daybreak on.
3. The retired ids map forward to `gpt-6-sol` with Daybreak on.
4. Daybreak Red is never requested.

## Spike: a live Turn on gpt-6-sol with Daybreak Blue

Run on 2026-12-15 against `codex app-server` 0.177.1 (types from
`codex app-server generate-ts --experimental`), on an account enrolled in Daybreak. Each Turn
was the prompt "Reply with the single word: ok" in an empty directory, read-only.

| Case | `initialize` | `thread/start` | `turn/start` | Outcome |
|---|---|---|---|---|
| A | `experimentalApi: true` | `gpt-6-sol`, no Daybreak fields | `cyberAccessProgram: "daybreakBlue"` | Completed, replied "ok" in 3.7 s |
| B | same | `gpt-6-sol`, `daybreakEnabled: true` | same | Completed; the thread reads back `daybreakEnabled: true`, nothing else differs |
| C | same | `gpt-6.3-astra` | same | Failed after about 21 s (see below) |
| D | `experimentalApi: false` | `gpt-6-sol` | same | `turn/start` refused at once |
| F | `experimentalApi: true` | `gpt-daybreak-blue-latest` | same | Completed: the alias still answers until the 18th |

What it settles:

- **`thread/start.daybreakEnabled` is not needed.** It is a saved choice for Codex's own
  clients; its doc says it "does not select a turn's `cyberAccessProgram` or grant access",
  and case A ran without it. Polaris keeps the choice in its own log and does not send it.
- **`daybreakProgramPropagationEnrolled` is not needed.** Every thread read back `false`
  (the account is not in that experiment) and the Turns ran. Polaris does not send it.
- **`experimentalApi` is needed** on the connection of any session that may ask for
  Daybreak. Without it `turn/start` answers the JSON-RPC error
  `{"code":-32600,"message":"turn/start.cyberAccessProgram requires experimentalApi capability"}`.
  `model/list` reports `availableAccessPrograms` with or without it.
- **A Model that doesn't take Daybreak is refused late and badly.** `turn/start` succeeds.
  Codex then retries the request ten times (five over WebSockets, a fallback warning, five
  over HTTPS), each an `error` notification with `willRetry: true`, and ends the Turn
  `failed` with `codexErrorInfo: {"httpConnectionFailed":{"httpStatusCode":403}}` and the
  message `unexpected status 403 Forbidden: {"detail":"Daybreak isn't available for this
  model. Turn off Daybreak or choose another model."}, url: …`. It is not `cyberPolicy`.
  So the Daemon refuses from the Model's row before the Turn, and reads this 403 as the
  same refusal when the row was stale.

Live `model/list` rows that day: `available` with `daybreakBlue` on `gpt-6-sol`,
`gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna` (and the hidden `gpt-reserve`
and `codex-auto-review`); `unavailableForModel` with only `standard` on `gpt-6.3-astra`,
`gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-astra`.

Not observed: a refusal for an account that is not enrolled (`enrollmentRequired`), and a
`cyberPolicy` stop on a Daybreak Turn. The Daemon sends the program on every Daybreak Turn,
and `standard` on every other one.

### A thread does not keep the program (V-434, 2026-12-24)

Codex takes `cyberAccessProgram` only on `turn/start`. `review/start` and
`thread/compact/start` have no such field in 0.177.1's experimental schema, and neither does
`thread/settings/update`, so `/review` and `/compact` can't ask for `standard`.

They don't need to in order to leave Daybreak. The real 0.177.1 app-server, pointed at a fake
model server, sent `access_programs: {"cyber":"daybreak_blue"}` for a Daybreak Turn and no
`access_programs` for the `/compact`, `/review` or program-less Turn right after one. Codex's
source agrees: the program is an option of the one Turn, and both calls start theirs with
default options (`core/src/session/handlers.rs`, read at 0.172.0
and 0.177.1). `daybreakSwitch.test.ts` repeats the check with
`POLARIS_E2E_CODEX=1`; run it when the supported Codex version moves.

So after Daybreak is switched off, `/review` and `/compact` run as in a session that never used
it: they name no program, and OpenAI's server chooses. What the server chooses was not observed.

## Decision

### A `daybreak` boolean travels with the Model

Wherever a Model, effort and service tier travel, `daybreak` travels too. Absent is off.

| Where | Field | Absent means |
|---|---|---|
| `StartSession`, and `session.start` through it | `daybreak?: boolean` | off |
| `SetModel`, `SessionModelChanged` | `daybreak?: boolean` | keep the session's |
| `ForkSession` | `daybreak?: boolean` | the parent's, for the same Harness and Model; else off |
| `AgentSession`, `Turn` | `daybreak: boolean` | false (logs from before it) |
| `HarnessSelection` (`suggested`, Constellation defaults, the Navigator Lead) | `daybreak?: boolean` | off |
| `SweepPair`, `TaskSweep.Pair`, `SweepPairing` | `daybreak?: boolean` | off |
| A Linked Device's `StartSession` | `daybreak?: boolean` | off |
| `ScheduleStartOptions` | `daybreak?: boolean` | off |
| `ReviewerChoice`, `ReviewerRun`, `Walkthrough` | `daybreak?: boolean` | off |
| `WalkthroughSettings` | `daybreak?: boolean` | the Reviewer's, for the same Harness and no Model of its own; else off |
| `SuggestedReplyFallback` | `daybreak?: boolean` | off |

Only Codex takes it. On another Harness the Daemon refuses `daybreak: true`, as it refuses
a service tier there; it never drops the option and runs the Turn without it.

### A Model says whether it takes Daybreak

`Model.daybreak` is `"available"`, `"enrollmentRequired"`, `"unavailable"`, or absent (null
reads the same) when the Harness reports nothing. The Codex driver fills it from each row's `availableAccessPrograms`:

| Codex row | `Model.daybreak` |
|---|---|
| `cyber` lists `daybreakBlue` and `daybreakAvailability` is `available` | `available` |
| `daybreakAvailability` is `enrollmentRequired` | `enrollmentRequired` |
| `unavailableForModel`, or `cyber` without `daybreakBlue` | `unavailable` |
| no `availableAccessPrograms`, or a value this build doesn't know (`default`) | absent |

`Model.gate` keeps its two values on the wire, since an older Daemon still sends
`gate: "daybreak"` on the alias's row. A Daemon with this ADR never sets it: no Model is
gated by Daybreak. `mythos` gating is unchanged.

### The account's Daybreak comes from the rows

`ModelAccess.daybreak` keeps its three values and is now `daybreakAccessOf(models)`: granted
when any Model's `daybreak` is `available`, not granted when some Model reports Daybreak and
none is available, unknown when none reports it.

### Refusals

- The account lacks Daybreak: `ModelAccessDenied` with `gate: "daybreak"`, as before.
- The Model doesn't take it: the copy is `DAYBREAK_UNAVAILABLE_ON_MODEL`. It is not a
  `ModelAccessDenied`, since the account has access.
- Daybreak Red: `DaybreakRedRefused` from the normalizer.

Codex's native `/review` and `/compact` do not use `turn/start` and cannot request a program.
With Daybreak on, Polaris refuses `/review` rather than run a review without it. `/compact`
can still summarize the thread, as automatic compaction does. If Codex stops compaction with
`cyberPolicy`, the Turn reports that error without retrying.

### One normalizer reads the retired ids

`normalizeDaybreak({ model, daybreak })` in `packages/protocol/src/daybreak.ts` is the only
place a retired id is read. It returns a `Result`:

- `gpt-daybreak-blue-latest`, `daybreak-blue-latest`, `daybreak-blue` (any case, a provider
  prefix kept) become `{ model: "gpt-6-sol", daybreak: true }`.
- `gpt-daybreak-red-latest`, `daybreak-red-latest`, `daybreak-red` fail with
  `DaybreakRedRefused`.
- Anything else passes, with an absent or null `daybreak` read as false.

The Daemon applies it where a pick enters (a command, a `suggested`, a Sweep pair, a saved
default) and where an old log is replayed into a new session, so a stored `daybreak-blue`
keeps working after the 18th. `MODEL_CATALOGUE` and `MODEL_ID_ALIASES` keep the retired ids:
Usage still prices the Turns that ran on them.

### Capability `session.daybreak`

Decoders ignore keys they don't know, so an older Daemon would drop `daybreak: true` and run
the Turn without the program. A Daemon advertises `session.daybreak` once it honours the
field, and a Client offers Daybreak only to a Daemon that does. Against an older Daemon a
Client keeps offering the alias's row while it lasts.

### Saved picks: Schedules, the Reviewer and Suggested Replies (ENG-1654)

These are picks a Host saves and runs later, so the choice is read again each time:

- A retired Blue id saved in one maps forward when it is read (`normalizedPick`): a Schedule in
  its fold and its row, a Reviewer choice and a fallback as their settings load.
- A Schedule that names Daybreak Red, or Daybreak off Codex, is refused when it is made or
  changed. The Reviewer's settings are saved as given and its session's start is refused.
- An agent's Schedule starts a session with Daybreak only when the agent's own session has it,
  and the Grant Approval names it. An agent without it can't change, resume or run such a
  Schedule, and a firing is refused once the session that made it runs without Daybreak.
- A Suggested Reply is a one-shot request, not a Turn of a session. It asks for
  `cyberAccessProgram: "daybreakBlue"` the same way, and checks the Model's row first, because a
  Model without Daybreak fails only after about 20 s. A fallback that can't run (Red, off Codex,
  a Model without Daybreak) hands over to the next one, as any failing fallback does.

A Daemon advertises `session.daybreak-choices` for these: one with only `session.daybreak` drops
the field from them.

So a Daybreak pick is never written to a Host without it, from Suggested Replies, the Reviewer, its
walkthrough or a Workspace's override: a Host must not run the plain Model where the user chose
Daybreak.

- Suggested Replies there use Automatic (`fallback: null`), a retired Blue id included. The Desktop
  App compares the Host with that value, so nothing is rewritten at each connect, and the full pick
  is written once the Host has the capability.
- The Reviewer, the walkthrough and an override keep what that Host has; the rest of a change (the
  run policy, other picks) is still written. A Reviewer pick made earlier isn't written when the
  Host is updated later: the page then says the Hosts differ, and the next change goes to all.
- Settings names the Hosts in one line under the pick, and an override on such a Host has no
  Daybreak chip.

## Compatibility

- Every new field is optional or has a decoding default, so payloads and logs from before it
  decode (`daybreak.test.ts`, `contract.test.ts`).
- A pick without Daybreak encodes exactly as before: no `daybreak` key is added.
- An older Client reading a newer Daemon's model list ignores `Model.daybreak` and sees no
  gated Daybreak Model; it can still start `gpt-6-sol`, without Daybreak.

## Consequences

- The Codex driver opts every connection that may run Daybreak into `experimentalApi`, sends
  `cyberAccessProgram: "daybreakBlue"` on each Turn of a session with `daybreak`, refuses
  from `Model.daybreak` before the Turn, and maps the 403 above to the same refusal.
- The engine carries `daybreak` from the commands through `SessionModelChanged` into
  `AgentSession`, `Turn` and the driver's Turn input.
- Sweeps name `gpt-6-sol` with `daybreak: true`; two pairs on one Model that differ only in
  Daybreak are not independent of each other.
- The Desktop App shows Daybreak as a switch on Models whose `daybreak` is `available`, and
  says why on the others.
