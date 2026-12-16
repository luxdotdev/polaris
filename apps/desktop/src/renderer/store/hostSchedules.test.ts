import { describe, expect, test } from "bun:test";
import {
  DomainEvent,
  HostStreamItem,
  type Schedule,
  ScheduleFiringOutcome,
  ScheduleRule,
  Sequence,
  SessionId,
  TurnId,
} from "@polaris/protocol";
import { fixtureSchedule } from "../features/schedule/preview/fixtures.ts";
import { applyHostItems, emptyHostModel } from "./hostModel.ts";
import { envelope } from "./fixtures.testing.ts";

/** A Snapshot, with D1's `schedules` field when given (the schema on this branch has none yet). */
const snapshot = (sequence: number, schedules?: ReadonlyArray<Schedule>) => {
  const item = HostStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(sequence),
    workspaces: [],
    worktrees: [],
    sessions: [],
  });

  return schedules === undefined ? item : Object.assign(item, { schedules });
};

const event = (sequence: number, e: DomainEvent) =>
  HostStreamItem.cases.Event.make({ envelope: envelope(sequence, e) });

const folded = (...items: ReadonlyArray<HostStreamItem>) =>
  applyHostItems(emptyHostModel, items).schedules;

describe("the Host feed folds Schedules", () => {
  test("a one-off's firing records the session and leaves it done", () => {
    const once = fixtureSchedule(1, {
      rule: ScheduleRule.cases.Once.make({ at: "2026-12-11T14:00:00.000Z" }),
    });

    const fired = folded(
      snapshot(1, [once]),
      event(
        2,
        DomainEvent.cases.ScheduleFired.make({
          scheduleId: once.id,
          scheduledFor: "2026-12-11T14:00:00.000Z",
          manual: false,
          missed: 0,
          sessionId: SessionId.make("ses-7"),
          turnId: null,
          nextFiringAt: null,
        })
      )
    ).get(once.id);

    expect(fired?.state).toBe("done");
    expect(fired?.lastFiring?.outcome).toEqual(
      ScheduleFiringOutcome.cases.Fired.make({ sessionId: SessionId.make("ses-7"), turnId: null })
    );
  });

  test("a handoff waits pending and moves the next firing; its outcome settles it", () => {
    const daily = fixtureSchedule(1);
    const scheduledFor = "2026-12-11T14:00:00.000Z";

    const handoff = {
      scheduledFor,
      manual: false,
      missed: 0,
      sessionId: SessionId.make("ses-7"),
      turnId: TurnId.make("turn-7"),
      retried: false,
    };

    const handedOff = event(
      2,
      DomainEvent.cases.ScheduleHandedOff.make({
        scheduleId: daily.id,
        handoff,
        nextFiringAt: "2026-12-12T14:00:00.000Z",
      })
    );

    const waiting = folded(snapshot(1, [daily]), handedOff).get(daily.id);
    expect(waiting?.pending).toEqual([handoff]);
    expect(waiting?.nextFiringAt).toBe("2026-12-12T14:00:00.000Z");

    const interrupted = folded(
      snapshot(1, [daily]),
      handedOff,
      event(
        3,
        DomainEvent.cases.ScheduleFailed.make({
          scheduleId: daily.id,
          scheduledFor,
          manual: false,
          reason: "interrupted",
          detail: "The Host restarted while sending it.",
          consecutiveFailures: 0,
          nextFiringAt: "2026-12-12T14:00:00.000Z",
        })
      )
    ).get(daily.id);

    expect(interrupted?.pending).toEqual([]);
    expect(interrupted?.state).toBe("active");
  });

  test("same-millisecond run-now admissions survive independently and a manual skip leaves the rule alone", () => {
    const daily = fixtureSchedule(1);
    const occurrence = { manual: true, missed: 0, scheduledFor: "2026-12-11T14:00:00.000Z" };

    const handoff = (firingId: string) => ({
      ...occurrence,
      firingId,
      sessionId: SessionId.make("s"),
      turnId: TurnId.make(`turn-${firingId}`),
      message: "Check the build",
      placement: null,
      retried: false,
    });

    const admitted = (sequence: number, firingId: string) =>
      event(
        sequence,
        DomainEvent.cases.ScheduleHandedOff.make({
          scheduleId: daily.id,
          handoff: handoff(firingId),
          nextFiringAt: daily.nextFiringAt,
        })
      );

    const admissions = [snapshot(1, [daily]), admitted(2, "first"), admitted(3, "second")];
    expect(folded(...admissions).get(daily.id)?.pending).toEqual([
      handoff("first"),
      handoff("second"),
    ]);

    const skipped = event(
      4,
      DomainEvent.cases.ScheduleSkipped.make({
        ...occurrence,
        scheduleId: daily.id,
        firingId: "first",
        reason: "missed",
        nextFiringAt: null,
      })
    );

    expect(folded(...admissions, skipped).get(daily.id)).toMatchObject({
      pending: [handoff("second")],
      state: "active",
      nextFiringAt: daily.nextFiringAt,
      lastFiring: { firingId: "first", manual: true },
    });
  });

  test("pausing clears the next firing, and resuming sets the one the Daemon computed", () => {
    const { id } = fixtureSchedule(1);

    const paused = folded(
      snapshot(1, [fixtureSchedule(1)]),
      event(2, DomainEvent.cases.SchedulePaused.make({ scheduleId: id, reason: "requested" }))
    ).get(id);

    expect(paused?.state).toBe("paused");
    expect(paused?.nextFiringAt).toBeNull();

    const resumed = folded(
      snapshot(1, [fixtureSchedule(1)]),
      event(2, DomainEvent.cases.SchedulePaused.make({ scheduleId: id, reason: "requested" })),
      event(
        3,
        DomainEvent.cases.ScheduleResumed.make({
          scheduleId: id,
          nextFiringAt: "2026-12-14T14:00:00.000Z",
        })
      )
    ).get(id);

    expect(resumed?.state).toBe("active");
    expect(resumed?.nextFiringAt).toBe("2026-12-14T14:00:00.000Z");
  });

  test("a failure keeps the count the Daemon sent, and cancelling removes the Schedule", () => {
    const { id } = fixtureSchedule(1);

    const failed = DomainEvent.cases.ScheduleFailed.make({
      scheduleId: id,
      scheduledFor: "2026-12-10T14:00:00.000Z",
      manual: true,
      reason: "start",
      detail: "Claude Code isn't signed in",
      consecutiveFailures: 3,
      nextFiringAt: "2026-12-14T14:00:00.000Z",
    });

    expect(
      folded(snapshot(1, [fixtureSchedule(1)]), event(2, failed)).get(id)?.consecutiveFailures
    ).toBe(3);
    expect(
      folded(
        snapshot(1, [fixtureSchedule(1)]),
        event(2, DomainEvent.cases.ScheduleCancelled.make({ scheduleId: id }))
      ).has(id)
    ).toBe(false);
  });

  test("a legacy Snapshot's automatic firing survives a later manual outcome and an old-format edit", () => {
    const at = "2026-12-11T14:00:00.000Z";

    const lastFiring = {
      at,
      scheduledFor: at,
      manual: false,
      missed: 0,
      outcome: ScheduleFiringOutcome.cases.Fired.make({
        sessionId: SessionId.make("s"),
        turnId: null,
      }),
    };

    const daily = fixtureSchedule(1, { lastFiring });

    const manual = {
      ...lastFiring,
      scheduledFor: "2026-12-11T14:01:00.000Z",
      manual: true,
      outcome: ScheduleFiringOutcome.cases.Skipped.make({ reason: "missed" }),
    };

    const skip = DomainEvent.cases.ScheduleSkipped.make({
      scheduleId: daily.id,
      scheduledFor: manual.scheduledFor,
      manual: true,
      missed: 0,
      firingId: "run-now",
      reason: "missed",
      nextFiringAt: daily.nextFiringAt,
    });

    const edit = fixtureSchedule(1, { message: "New message", lastFiring: manual });

    expect(
      folded(
        snapshot(1, [daily]),
        event(2, skip),
        event(3, DomainEvent.cases.ScheduleChanged.make({ schedule: edit }))
      ).get(daily.id)
    ).toMatchObject({ message: "New message", lastAutomaticAt: at, lastFiring: manual });
  });

  test("a new Snapshot replaces the Schedules, as a reconnect does", () => {
    const schedules = folded(snapshot(1, [fixtureSchedule(1)]), snapshot(9, [fixtureSchedule(2)]));

    expect([...schedules.keys()]).toEqual([fixtureSchedule(2).id]);
  });
});

describe("Schedule alerts", () => {
  const sync = (sequence: number) =>
    HostStreamItem.cases.Synchronized.make({ sequence: Sequence.make(sequence) });

  const listed = fixtureSchedule(1);
  const due = "2026-12-13T14:00:00.000Z";

  const paused = (reason: "requested" | "failures" | "target") =>
    DomainEvent.cases.SchedulePaused.make({ scheduleId: listed.id, reason });

  const skipped = (reason: "missed" | "overlap") =>
    DomainEvent.cases.ScheduleSkipped.make({
      scheduleId: listed.id,
      scheduledFor: due,
      missed: 1,
      reason,
      nextFiringAt: null,
    });

  const failed = (reason: "start" | "revoked" | "limit" | "target") =>
    DomainEvent.cases.ScheduleFailed.make({
      scheduleId: listed.id,
      scheduledFor: due,
      manual: false,
      reason,
      detail: "",
      consecutiveFailures: 1,
      nextFiringAt: null,
    });

  const alerts = (...items: ReadonlyArray<HostStreamItem>): ReadonlyArray<unknown> =>
    applyHostItems(emptyHostModel, items).scheduleAlerts.map(({ kind, ...rest }) => ({
      kind,
      reason: "reason" in rest ? rest.reason : undefined,
    }));

  test("a Snapshot's paused Schedule and events caught up before Synchronized raise nothing", () => {
    const pausedBefore = fixtureSchedule(2, { state: "paused", pauseReason: "failures" });

    expect(
      alerts(snapshot(1, [listed, pausedBefore]), event(2, paused("failures")), sync(2))
    ).toEqual([]);
  });

  test.each([
    ["a pause Polaris made for failures", paused("failures"), "paused", "failures"],
    ["a pause for a gone session", paused("target"), "paused", "target"],
    ["a time missed past its grace", skipped("missed"), "skipped", undefined],
    ["a firing refused for revoked authority", failed("revoked"), "refused", "revoked"],
    ["a firing refused at the running limit", failed("limit"), "refused", "limit"],
  ])("live, %s raises one", (_name, e, kind, reason) => {
    expect(alerts(snapshot(1, [listed]), sync(1), event(2, e))).toEqual([{ kind, reason }]);
  });

  test.each([
    ["a pause the user asked for", paused("requested")],
    ["a skip for overlap", skipped("overlap")],
    ["a firing that couldn't start", failed("start")],
  ])("live, %s stays quiet", (_name, e) => {
    expect(alerts(snapshot(1, [listed]), sync(1), event(2, e))).toEqual([]);
  });

  test("an event for a Schedule the model doesn't list raises nothing", () => {
    expect(alerts(snapshot(1, []), sync(1), event(2, paused("failures")))).toEqual([]);
  });
});
