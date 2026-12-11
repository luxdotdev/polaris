import { expect, test } from "bun:test";
import {
  DomainEvent,
  ScheduleAuthority,
  type ScheduleHandoff,
  ScheduleRule,
  SessionId,
  Starter,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { nextAfter } from "./due.ts";
import { scheduleOf } from "./authority.testing.ts";
import { emptySchedules, foldSchedule, patchSchedule } from "./fold.ts";

const at = "2026-12-11T14:00:00.000Z";

const next = "2026-12-12T14:00:00.000Z";

const schedule = patchSchedule(
  scheduleOf(
    {
      creator: Starter.cases.User.make({}),
      chain: [],
      authority: ScheduleAuthority.cases.User.make({}),
    },
    WorkspaceId.make("w")
  ),
  { nextFiringAt: next }
);

const created = foldSchedule(
  emptySchedules,
  DomainEvent.cases.ScheduleCreated.make({ schedule }),
  at
);

const occurrence = { scheduleId: schedule.id, scheduledFor: at, manual: true, missed: 0 };

const original = {
  scheduledFor: at,
  manual: true,
  missed: 0,
  sessionId: SessionId.make("s"),
  turnId: TurnId.make("old-turn"),
  retried: false,
};

const handoff = (firingId: string) => ({
  ...original,
  firingId,
  message: "The admitted message",
  placement: null,
  turnId: TurnId.make(`turn-${firingId}`),
});

const handedOff = (h: ScheduleHandoff) =>
  DomainEvent.cases.ScheduleHandedOff.make({
    scheduleId: schedule.id,
    handoff: h,
    nextFiringAt: next,
  });

test("same-millisecond run-now admissions settle separately, including a manual skip", () => {
  const first = handoff("request-a");
  const second = handoff("request-b");
  const admitted = foldSchedule(foldSchedule(created, handedOff(first), at), handedOff(second), at);
  expect(admitted.schedules.get(schedule.id)?.pending).toEqual([first, second]);

  const skipped = foldSchedule(
    admitted,
    DomainEvent.cases.ScheduleSkipped.make({
      ...occurrence,
      firingId: second.firingId,
      reason: "missed",
      nextFiringAt: null,
    }),
    at
  );

  expect(skipped.schedules.get(schedule.id)).toMatchObject({
    pending: [first],
    state: "active",
    nextFiringAt: next,
    lastFiring: { firingId: second.firingId, manual: true },
  });

  const fired = foldSchedule(
    skipped,
    DomainEvent.cases.ScheduleFired.make({
      ...occurrence,
      firingId: first.firingId,
      sessionId: first.sessionId,
      turnId: first.turnId,
      nextFiringAt: next,
    }),
    at
  );

  expect(fired.schedules.get(schedule.id)).toMatchObject({
    pending: [],
    lastFiring: { firingId: first.firingId },
  });
});

test("a legacy outcome only settles an unkeyed handoff, never a new one at the same instant", () => {
  const newer = handoff("new");
  const mixed = foldSchedule(foldSchedule(created, handedOff(original), at), handedOff(newer), at);

  const failed = foldSchedule(
    mixed,
    DomainEvent.cases.ScheduleFailed.make({
      ...occurrence,
      reason: "start",
      detail: "not sent",
      consecutiveFailures: 1,
      nextFiringAt: next,
    }),
    at
  );

  expect(failed.schedules.get(schedule.id)?.pending).toEqual([newer]);
});

test("boot settles an old handoff by its Turn id and closes a stranded active Schedule", () => {
  const stranded = patchSchedule(schedule, { pending: [original], nextFiringAt: null });

  const loaded = foldSchedule(
    emptySchedules,
    DomainEvent.cases.ScheduleCreated.make({ schedule: stranded }),
    at
  );

  const failed = foldSchedule(
    loaded,
    DomainEvent.cases.ScheduleFailed.make({
      ...occurrence,
      firingId: "legacy:old-turn",
      reason: "interrupted",
      detail: "Interrupted",
      consecutiveFailures: 0,
      nextFiringAt: null,
    }),
    at
  );

  expect(failed.schedules.get(schedule.id)).toMatchObject({
    pending: [],
    nextFiringAt: null,
    state: "done",
    lastFiring: { firingId: "legacy:old-turn" },
  });
});

test("an edit after a manual run cannot put the next firing two minutes after an automatic one", () => {
  const fired = (scheduledFor: string, manual: boolean) =>
    DomainEvent.cases.ScheduleFired.make({
      ...occurrence,
      scheduledFor,
      manual,
      firingId: `firing-${scheduledFor}`,
      sessionId: original.sessionId,
      turnId: original.turnId,
      nextFiringAt: next,
    });

  const automatic = foldSchedule(created, fired(at, false), at);
  const now = "2026-12-11T14:01:00.000Z";
  const manual = foldSchedule(automatic, fired(now, true), now);

  const edited = patchSchedule(manual.schedules.get(schedule.id)!, {
    rule: ScheduleRule.cases.Cron.make({ expression: "2 * * * *" }),
    zone: "UTC",
    endsAt: "2026-12-11T14:30:00.000Z",
  });

  expect(edited.lastAutomaticAt).toBe(at);
  expect(nextAfter(edited, Date.parse(now))).toBeNull();
});

test("a late automatic failure and a subsequent automatic skip cannot move the elapsed floor", () => {
  const failed = (scheduledFor: string) =>
    DomainEvent.cases.ScheduleFailed.make({
      ...occurrence,
      scheduledFor,
      manual: false,
      firingId: `automatic-${scheduledFor}`,
      reason: "start",
      detail: "not sent",
      consecutiveFailures: 1,
      nextFiringAt: next,
    });

  const first = foldSchedule(created, failed(at), at);
  const older = foldSchedule(first, failed("2026-12-11T13:00:00.000Z"), at);

  const skipped = foldSchedule(
    older,
    DomainEvent.cases.ScheduleSkipped.make({
      ...occurrence,
      scheduledFor: "2026-12-11T15:00:00.000Z",
      manual: false,
      firingId: "automatic-skip",
      reason: "overlap",
      nextFiringAt: next,
    }),
    next
  );

  expect(skipped.schedules.get(schedule.id)?.lastAutomaticAt).toBe(at);
});
