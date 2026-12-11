# The time reader

The live `ScheduleTimeReader` (ADR 0145, ENG-1512): plain words, an IANA zone and now in; a
checked rule with its reading, `Unreadable`, `ScheduleTooOften` or
`ScheduleTimeReaderUnavailable` out. `scheduleTimeReaderLive()` builds it on `Availability`
(and `UsageIndex` when present). `../rpc.ts` mounts it as `scheduleHandlersLive`.

- **Words first** (`words.ts`): the When popover's presets ("In 1 hour", "Tomorrow 9:00",
  "Weekdays 9:00", "Weekly") and simple forms ("in 10 minutes", "today at 17:30", "every
  sunday at noon", "daily at 9", "every 15 minutes", "hourly", "every 6 hours") are read in
  code and never reach a model. "Weekly" is this weekday at this minute, from next week.
- **Then one model** (`prompt.ts`, `service.ts`): the `schedules.timeReader` Host Setting, then
  `AUTO_SCHEDULE_TIME_READERS` (Suggested Reply's picks), each kept when an inline runner drives
  it, its Harness is ready and not at a Plan Limit (`candidates.ts`). A reader that fails hands
  over to the next within `READ_TIMEOUT` (15 s); none ready or all failing is `Unavailable`.
  The model runs with tools off in a fresh private directory, like Suggested Reply.
- **The answer is untrusted.** It must decode as `{kind, at, cron}`: a once is a local
  `YYYY-MM-DDTHH:MM` converted in the zone by code, a repeat a `CronExpression` (five fields
  Effect `Cron` accepts). Anything else is `Unreadable`, and no other model is asked.
- **Checks** (`rule.ts`): a one-off at or before now, or a cron that never matches again, is
  `Unreadable`; a repeat that can fire twice within 5 minutes is `ScheduleTooOften`.
- **The reading** (`reading.ts`) is written by code from the checked rule: "Sundays at 12:00 ·
  next Dec 13 · New York time", or "Tomorrow at 09:00 · New York time" for a one-off. A rule
  with no plain wording reads "On the rule 0 9 1-7 6 1".

Focused checks: `bun test apps/daemon/src/schedules/timeReader`.
