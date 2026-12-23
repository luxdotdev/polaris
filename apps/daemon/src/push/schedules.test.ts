/** ENG-1517: Schedule trouble reaches the phone, live and for what a Host slept through. */
import { expect, test } from "bun:test";
import {
  DomainEvent,
  Schedule,
  ScheduleAuthority,
  type ScheduleFailureReason,
  ScheduleId,
  ScheduleShortId,
  ScheduleTarget,
  SessionId,
  Starter,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import type { PushMessage } from "@polaris/protocol/relay";
import { Deferred, Effect, Layer, Stream } from "effect";
import { RelayRoute } from "../linkedDevices/route.ts";
import { HostPresence } from "../presence/index.ts";
import { fixture, setTime } from "../schedules/handoff.testing.ts";
import {
  create,
  cron,
  daemon,
  firedAt,
  NEW_SESSION,
  registerWorkspace,
  run,
  scheduleInput,
} from "../schedules/live.testing.ts";
import { makePushNotifier, PushHostEvents } from "./notifier.ts";
import { emptyPlan, planItem, type PlanState, type Push } from "./plan.ts";
import { type PlannedSchedules, planSchedules } from "./schedules.ts";
import { event, pushRoute, session, SESSION_ID, snapshot, synchronized } from "./push.testing.ts";

const id = ScheduleId.make("nightly");

const workspace = new Workspace({
  id: WorkspaceId.make("w1"),
  path: "/repo",
  name: "webapp",
  isGitRepo: true,
  worktreeRoot: "/repo.worktrees",
  hidden: false,
  registeredAt: "2026-12-10T15:00:00.000Z",
});

const schedule = (target: ScheduleTarget = NEW_SESSION) =>
  new Schedule({
    ...scheduleInput(workspace.id, { rule: cron("0 9 * * *") }),
    id,
    shortId: ScheduleShortId.make("s1"),
    zone: "America/New_York",
    graceSeconds: 3600,
    endsAt: null,
    target,
    creator: Starter.cases.User.make({}),
    chain: [],
    authority: ScheduleAuthority.cases.User.make({}),
    state: "active",
    pauseReason: null,
    nextFiringAt: "2026-12-13T14:00:00.000Z",
    lastFiring: null,
    consecutiveFailures: 0,
    createdAt: "2026-12-10T15:00:00.000Z",
  });

const base = {
  scheduleId: id,
  scheduledFor: "2026-12-13T14:00:00.000Z",
  nextFiringAt: "2026-12-14T14:00:00.000Z",
};

const paused = (reason: "failures" | "target" | "invalid" | "user" | "requested") =>
  DomainEvent.cases.SchedulePaused.make({ scheduleId: id, reason });

const skipped = (reason: "missed" | "overlap") =>
  DomainEvent.cases.ScheduleSkipped.make({ ...base, missed: 0, reason });

const failed = (reason: ScheduleFailureReason, consecutiveFailures = 1) =>
  DomainEvent.cases.ScheduleFailed.make({
    ...base,
    manual: false,
    reason,
    detail: "why",
    consecutiveFailures,
  });

/** What the live events push, in a Workspace with one session and the Schedule. */
const pushed = (events: ReadonlyArray<DomainEvent>, target?: ScheduleTarget) => {
  let state: PlanState = emptyPlan;
  let book: PlannedSchedules["book"] | null = null;
  const sent: Array<Push> = [];
  const context = { hostId: "host-1", hostName: "studio", now: 0 };

  const items = [
    snapshot(),
    synchronized(),
    ...[
      DomainEvent.cases.WorkspaceRegistered.make({ workspace }),
      DomainEvent.cases.ScheduleCreated.make({ schedule: schedule(target) }),
      ...events,
    ].map((e) => event(e)),
  ];

  for (const item of items) {
    state = planItem(state, item, context).state;
    const planned = planSchedules(book, item, state, context);
    book = planned.book;
    sent.push(...planned.send);
  }

  return sent;
};

test("a missed time says when it was due in the Schedule's zone, and which Schedule", () => {
  expect(pushed([skipped("missed")])).toMatchObject([
    {
      automatic: false,
      message: {
        kind: "notify",
        sessionId: "",
        title: "Schedule skipped",
        subtitle: "studio · webapp",
        body: "It was due Dec 13 at 9:00 while the host was off or asleep, past its grace period. “Check the nightly build”",
      },
    },
  ]);
});

test.each([
  ["a refusal for authority", [failed("revoked")], ["Schedule refused"]],
  ["a refusal for the running limit", [failed("limit")], ["Schedule refused"]],
  ["a pause for its target", [failed("target"), paused("target")], ["Schedule paused"]],
  ["a pause for its rule", [paused("invalid")], ["Schedule paused"]],
  ["the refusal that pauses it", [failed("revoked", 3), paused("failures")], ["Schedule paused"]],
  ["one failed start", [failed("start")], []],
  ["a skip for overlap", [skipped("overlap")], []],
  ["the user's pause", [paused("user")], []],
  ["an agent's pause", [paused("requested")], []],
] as const)("%s pushes %j", (_, events, titles) => {
  expect(pushed(events).map((p) => p.message.title)).toEqual([...titles]);
});

test("a tap opens an own-session Schedule's session, unless it was deleted", () => {
  const own = (sessionId: SessionId) => ScheduleTarget.cases.OwnSession.make({ sessionId });

  const opens = (target: ScheduleTarget) =>
    pushed([paused("failures")], target).map((p) => p.message.sessionId);

  expect(opens(own(session.id))).toEqual([SESSION_ID]);
  expect(opens(own(SessionId.make("gone")))).toEqual([""]);
});

/** A phone behind a relay that isn't connected until `connect`. */
const phone = () => {
  const woken: Array<PushMessage> = [];
  const listeners = new Set<() => void>();
  let up = false;

  const route = pushRoute({
    wake: (message) => {
      if (!up) return "unavailable";
      woken.push(message);

      return "sent";
    },
    watchLive: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  });

  const connect = () => {
    up = true;
    listeners.forEach((listener) => listener());
  };

  return { route, woken, connect };
};

test("a Host's first Schedule, made while the notifier follows, is pushed when it is paused", async () => {
  const woken = Deferred.makeUnsafe<string>();

  const route = pushRoute({
    wake: (message) => {
      Deferred.doneUnsafe(woken, Effect.succeed(message.title));

      return "sent";
    },
  });

  const events = PushHostEvents.of({
    subscribe: () =>
      Stream.fromIterable([
        snapshot(),
        synchronized(),
        event(DomainEvent.cases.ScheduleCreated.make({ schedule: schedule() })),
        event(paused("failures")),
      ]),
    isDigestTurn: () => Effect.succeed(false),
    attemptFailure: () => Effect.succeed(null),
  });

  const title = await Effect.gen(function* () {
    yield* Layer.build(
      makePushNotifier().pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(PushHostEvents)(events),
            Layer.succeed(RelayRoute)(route),
            Layer.succeed(HostPresence)(HostPresence.make({ leaseMs: 60_000 }))
          )
        )
      )
    );

    return yield* Deferred.await(woken);
  }).pipe(Effect.scoped, Effect.runPromise);

  expect(title).toBe("Schedule paused");
});

test("a time missed while the Host was off is pushed once the relay connects, after the restart that found it", async () => {
  const f = fixture();

  const scheduleId = await run(
    daemon(f),
    Effect.gen(function* () {
      yield* setTime(f, "2026-12-10T15:00:00.000Z");

      const input = scheduleInput(yield* registerWorkspace, {
        rule: cron("0 16 * * *"),
        graceSeconds: 60,
      });

      yield* create(input);

      return input.scheduleId;
    })
  );

  const restartedAt = "2026-12-10T20:00:00.000Z";
  const device = phone();
  const refused = Deferred.makeUnsafe<void>();
  const delivered = Deferred.makeUnsafe<void>();
  // The Host is down through 16:00, so the clock moves before the second Daemon starts.
  await Effect.runPromise(setTime(f, restartedAt));

  await run(
    daemon(f),
    Effect.gen(function* () {
      // The skip is committed before the notifier follows the Host stream.
      yield* firedAt(scheduleId, "2026-12-10T16:00:00.000Z");
      let connected = false;

      yield* Layer.build(
        makePushNotifier({
          startedAt: Date.parse(restartedAt),
          onPending: (pending) => {
            if (pending === 0) Deferred.doneUnsafe(connected ? delivered : refused, Effect.void);
          },
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              PushHostEvents.engine,
              Layer.succeed(RelayRoute)(device.route),
              Layer.succeed(HostPresence)(HostPresence.make({ leaseMs: 60_000 }))
            )
          )
        )
      );

      yield* Deferred.await(refused);
      connected = true;
      device.connect();
      yield* Deferred.await(delivered);
    }).pipe(Effect.scoped)
  );

  expect(device.woken.map((m) => m.title)).toEqual(["Schedule skipped"]);
});
