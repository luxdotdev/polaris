import {
  DomainEvent,
  EventEnvelope,
  HostStreamItem,
  Schedule,
  ScheduleAuthority,
  ScheduleFiringOutcome,
  ScheduleId,
  SchedulePlacement,
  ScheduleRule,
  ScheduleTarget,
  ScheduleShortId,
  Sequence,
  SessionId,
  Starter,
  WorkspaceId,
} from "@polaris/protocol";
import { describe, expect, test } from "bun:test";
import { Effect, Stream } from "effect";
import {
  applyScheduleEvent,
  scheduleBook,
  type SchedulesConnection,
  watchSchedules,
} from "./schedules.ts";

const AT = "2026-12-10T12:00:00.000Z";

const schedule = (n: number, fields: Partial<Schedule> = {}) =>
  new Schedule({
    id: ScheduleId.make(`sch-${n}`),
    shortId: ScheduleShortId.make(`s${n}`),
    workspaceId: WorkspaceId.make("webapp"),
    message: `Message ${n}`,
    rule: ScheduleRule.cases.Cron.make({ expression: "0 9 * * 1-5" }),
    zone: "America/New_York",
    graceSeconds: 3600,
    endsAt: null,
    target: ScheduleTarget.cases.NewSession.make({
      start: {
        harness: "claude",
        model: null,
        effort: null,
        permissionMode: "auto",
        placement: SchedulePlacement.cases.InPlace.make({}),
      },
    }),
    creator: Starter.cases.User.make({}),
    chain: [],
    authority: ScheduleAuthority.cases.User.make({}),
    state: "active",
    pauseReason: null,
    nextFiringAt: `2026-12-1${n}T14:00:00.000Z`,
    lastFiring: null,
    consecutiveFailures: 0,
    createdAt: AT,
    ...fields,
  });

const envelope = (sequence: number, event: DomainEvent) =>
  new EventEnvelope({ sequence: Sequence.make(sequence), occurredAt: AT, commandId: null, event });

const listed = (sequence: number, ...schedules: ReadonlyArray<Schedule>) =>
  scheduleBook({ sequence: Sequence.make(sequence), schedules });

describe("applyScheduleEvent", () => {
  test("an event the list already holds is not applied again", () => {
    const book = listed(10, schedule(1));

    const cancelled = applyScheduleEvent(
      book,
      envelope(10, DomainEvent.cases.ScheduleCancelled.make({ scheduleId: schedule(1).id }))
    );

    expect([...cancelled.schedules.keys()]).toEqual([schedule(1).id]);
  });

  test("a one-off's firing records the session and leaves it done", () => {
    const once = schedule(1, {
      rule: ScheduleRule.cases.Once.make({ at: "2026-12-11T14:00:00.000Z" }),
    });

    const fired = applyScheduleEvent(
      listed(1, once),
      envelope(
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
    ).schedules.get(once.id);

    expect(fired?.state).toBe("done");
    expect(fired?.nextFiringAt).toBeNull();
    expect(fired?.lastFiring?.outcome).toEqual(
      ScheduleFiringOutcome.cases.Fired.make({ sessionId: SessionId.make("ses-7"), turnId: null })
    );
  });

  test("pausing clears the next firing, and resuming sets the one the Daemon computed", () => {
    const id = schedule(1).id;

    const paused = applyScheduleEvent(
      listed(1, schedule(1)),
      envelope(2, DomainEvent.cases.SchedulePaused.make({ scheduleId: id, reason: "requested" }))
    );

    expect(paused.schedules.get(id)?.state).toBe("paused");
    expect(paused.schedules.get(id)?.nextFiringAt).toBeNull();

    const resumed = applyScheduleEvent(
      paused,
      envelope(
        3,
        DomainEvent.cases.ScheduleResumed.make({
          scheduleId: id,
          nextFiringAt: "2026-12-14T14:00:00.000Z",
        })
      )
    );

    expect(resumed.schedules.get(id)?.state).toBe("active");
    expect(resumed.schedules.get(id)?.nextFiringAt).toBe("2026-12-14T14:00:00.000Z");
  });

  test("a third failure in a row keeps the count the Daemon sent", () => {
    const id = schedule(1).id;

    const failed = applyScheduleEvent(
      listed(1, schedule(1)),
      envelope(
        2,
        DomainEvent.cases.ScheduleFailed.make({
          scheduleId: id,
          scheduledFor: AT,
          manual: true,
          reason: "start",
          detail: "Claude Code isn't signed in",
          consecutiveFailures: 3,
          nextFiringAt: "2026-12-14T14:00:00.000Z",
        })
      )
    ).schedules.get(id);

    expect(failed?.consecutiveFailures).toBe(3);
    expect(failed?.lastFiring?.manual).toBe(true);
    expect(failed?.lastFiring?.outcome).toEqual(
      ScheduleFiringOutcome.cases.Failed.make({
        reason: "start",
        detail: "Claude Code isn't signed in",
      })
    );
  });
});

const snapshot = (sequence: number) =>
  HostStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(sequence),
    workspaces: [],
    worktrees: [],
    sessions: [],
  });

const event = (e: EventEnvelope) => HostStreamItem.cases.Event.make({ envelope: e });

const connection = (
  items: ReadonlyArray<HostStreamItem>,
  lists: ReadonlyArray<ReturnType<typeof listed>>,
  capabilities: ReadonlyArray<"schedules"> = ["schedules"]
): SchedulesConnection & { readonly listedTimes: () => number } => {
  let calls = 0;

  return {
    listedTimes: () => calls,
    subscribeHost: Stream.fromIterable(items),
    session: Effect.succeed({
      capabilities,
      client: {
        "schedules.list": () =>
          Effect.sync(() => {
            const book = lists[Math.min(calls, lists.length - 1)];

            calls += 1;

            return {
              sequence: book?.sequence ?? Sequence.make(0),
              schedules: [...(book?.schedules.values() ?? [])],
            };
          }),
      },
    }),
  };
};

const run = (conn: SchedulesConnection) =>
  Effect.runPromise(Stream.runCollect(watchSchedules(conn))).then((lists) =>
    [...lists].map((list) => list.map((s): string => s.shortId))
  );

describe("watchSchedules", () => {
  test("lists at the Snapshot, then applies only the events after the list", async () => {
    const created = DomainEvent.cases.ScheduleCreated.make({ schedule: schedule(2) });

    const conn = connection(
      [
        snapshot(4),
        // Already in the list (sequence 6), so not applied twice; 7 is new.
        event(
          envelope(6, DomainEvent.cases.ScheduleCancelled.make({ scheduleId: schedule(9).id }))
        ),
        event(envelope(7, created)),
      ],
      [listed(6, schedule(1))]
    );

    expect(await run(conn)).toEqual([["s1"], ["s1", "s2"]]);
  });

  test("a later Snapshot lists again, so a gap in the stream can't leave a stale list", async () => {
    const conn = connection(
      [snapshot(1), snapshot(20)],
      [listed(1, schedule(1)), listed(20, schedule(1), schedule(3))]
    );

    expect(await run(conn)).toEqual([["s1"], ["s1", "s3"]]);
    expect(conn.listedTimes()).toBe(2);
  });

  test("a Daemon without Schedules is never asked", async () => {
    const conn = connection([snapshot(1)], [listed(1, schedule(1))], []);

    expect(await run(conn)).toEqual([]);
    expect(conn.listedTimes()).toBe(0);
  });
});
