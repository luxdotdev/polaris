/** The live scheduler over a real Engine, fake Harnesses and a TestClock, for its tests. */
import { join } from "node:path";
import {
  Command,
  DomainEvent,
  type CommandId,
  type Schedule,
  ScheduleAuthority,
  type ScheduleCreateInput,
  ScheduleId,
  ScheduleRule,
  SchedulePlacement,
  ScheduleTarget,
  type SessionId,
  SessionPlacement,
  Starter,
  type TurnId,
  type WorkspaceId,
} from "@polaris/protocol";
import { Clock, Effect, Layer, Predicate, Scope } from "effect";
import { TestClock } from "effect/testing";
import { Engine } from "../engine/Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  type FakeDriver,
  type Fakes,
  tempDir,
} from "../engine/testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { type Actor, userActor } from "../transport/actor.ts";
import type { ScheduleDriver } from "./driver.testing.ts";
import { waitForEvent, waitForModel } from "./events.testing.ts";
import { SchedulesLive } from "./live.ts";
import { type FireRefusal, ScheduleAuthorityPolicy } from "./policy.ts";
import { Schedules } from "./service.ts";
import { command } from "./testing.ts";

export type Env = Engine | EventStore | Schedules;

export const testClock = () =>
  Effect.runSync(TestClock.make().pipe(Effect.provideService(Scope.Scope, Scope.makeUnsafe())));

/** Agents allowed as the default policy's user is, and a fire-time check the test sets. */
export const permissivePolicy = (
  check: (schedule: Schedule, model: ReadModel) => FireRefusal | null = () => null
) =>
  Layer.succeed(
    ScheduleAuthorityPolicy,
    ScheduleAuthorityPolicy.of({
      admit: (_input, by) =>
        Effect.succeed(
          by.kind === "agentSession"
            ? {
                creator: Starter.cases.AgentSession.make({ sessionId: by.sessionId }),
                chain: [by.sessionId],
                authority: ScheduleAuthority.cases.Agent.make({
                  grant: ["schedule"],
                  held: "session",
                  permissionMode: "supervised",
                }),
              }
            : {
                creator: Starter.cases.User.make({}),
                chain: [],
                authority: ScheduleAuthority.cases.User.make({}),
              }
        ),
      authorize: () => Effect.void,
      refusedAtCommit: () => null,
      userPaused: () => [],
      sees: () => true,
      check,
      limitAtCommit: () => null,
    })
  );

/** A Daemon on `filename` whose Engine and scheduler run on `clock`. */
export const daemon = (options: {
  readonly filename: string;
  readonly driver: FakeDriver;
  readonly fakes: Fakes;
  readonly clock: TestClock.TestClock;
  readonly policy?: Layer.Layer<ScheduleAuthorityPolicy, never, Engine | EventStore>;
  readonly wrapStore?: (store: EventStore["Service"]) => EventStore["Service"];
}): Layer.Layer<Env> =>
  SchedulesLive.pipe(
    Layer.provide(options.policy ?? permissivePolicy()),
    Layer.provideMerge(
      engineLayer({
        filename: options.filename,
        fakes: options.fakes,
        drivers: [options.driver],
        ...(options.wrapStore && { wrapStore: options.wrapStore }),
      })
    ),
    Layer.provide(Layer.succeed(Clock.Clock)(options.clock))
  );

export const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env>) =>
  Effect.runPromise(program.pipe(Effect.provide(layer)));

/** A fresh database path for one scheduler's tests. */
export const stateFile = () => join(tempDir(), "state.sqlite");

export const dispatch = (command: Command, commandId: CommandId = cid()) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId, command, deviceLabel: "MacBook" })
  );

export const registerWorkspace = Effect.gen(function* () {
  const repo = fakeRepo();
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
  const model = yield* Effect.flatMap(EventStore, (store) => store.model);

  return [...model.workspaces.values()].find((w) => w.path === repo)!.id;
});

/** A session the user started, Working on its first Turn. */
export const startSession = (workspaceId: WorkspaceId, sessionId: SessionId) =>
  Effect.gen(function* () {
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId,
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Refactor the parser",
        attachments: [],
      })
    );
    yield* waitForModel((m) => m.sessions.get(sessionId)?.session.state === "working");
  });

/** The Harness ends the Turn it was last handed in `sessionId`. */
export const endTurn = (driver: ScheduleDriver, sessionId: SessionId) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const model = yield* store.model;
    const turnId = model.sessions.get(sessionId)!.turns.at(-1)!.id;
    yield* driver.submitted(sessionId, turnId);
    driver
      .latest(sessionId)!
      .emit(HarnessEvent.TurnEnded({ turnId, status: "completed", error: null }));
    yield* waitForEvent(DomainEvent.guards.TurnEnded, (e) => e.turn.id === turnId, {
      sessionId,
      types: ["TurnEnded"],
    });
  });

/** The Harness ends its Turn and is handed the named queued Turn. */
export const nextTurn = (driver: ScheduleDriver, sessionId: SessionId, queued: TurnId) =>
  endTurn(driver, sessionId).pipe(Effect.andThen(driver.submitted(sessionId, queued)));

export const NEW_SESSION = ScheduleTarget.cases.NewSession.make({
  start: {
    harness: "claude",
    model: null,
    effort: null,
    permissionMode: "supervised",
    placement: SchedulePlacement.cases.InPlace.make({}),
  },
});

let made = 0;

export const scheduleInput = (
  workspaceId: WorkspaceId,
  fields: Partial<ScheduleCreateInput> & Pick<ScheduleCreateInput, "rule">
): ScheduleCreateInput => ({
  scheduleId: ScheduleId.make(`schedule-${++made}`),
  workspaceId,
  message: "Check the nightly build",
  zone: "UTC",
  target: NEW_SESSION,
  ...fields,
});

export const cron = (expression: string) => ScheduleRule.cases.Cron.make({ expression });

export const create = (input: ScheduleCreateInput, by: Actor = userActor) =>
  Effect.flatMap(Schedules, (schedules) => schedules.create(input, by, command()));

export const runNow = (id: ScheduleId, commandId: CommandId, by: Actor = userActor) =>
  Effect.flatMap(Schedules, (schedules) => schedules.runNow(id, by, commandId));

export const cancel = (id: ScheduleId, commandId: CommandId, by: Actor = userActor) =>
  Effect.flatMap(Schedules, (schedules) => schedules.cancel(id, by, commandId));

const settlementTags = ["ScheduleFired", "ScheduleFailed", "ScheduleSkipped"] as const;

const settlement = DomainEvent.isAnyOf(settlementTags);

export const settledFiring = (id: ScheduleId, firingId: string) =>
  waitForEvent(settlement, (e) => e.scheduleId === id && e.firingId === firingId, {
    types: settlementTags,
  });

/** The Schedule after the named occurrence has a terminal event. */
export const firedAt = (id: ScheduleId, scheduledFor: string) =>
  waitForEvent(settlement, (e) => e.scheduleId === id && e.scheduledFor === scheduledFor, {
    types: settlementTags,
  }).pipe(
    Effect.andThen(
      Effect.flatMap(EventStore, (store) =>
        Effect.map(store.model, (model) => model.schedules!.schedules.get(id)!)
      )
    )
  );

export const advanceToFiring = (clock: TestClock.TestClock, id: ScheduleId, at: string) =>
  clock.setTime(Date.parse(at)).pipe(Effect.andThen(firedAt(id, at)));

/** The Schedule once the firing for `scheduledFor` is handed to the Engine and not yet settled. */
export const handedOffAt = (id: ScheduleId, scheduledFor: string) =>
  waitForModel(
    (m) =>
      m.schedules?.schedules.get(id)?.pending.some((h) => h.scheduledFor === scheduledFor) ?? false
  ).pipe(Effect.map((m) => m.schedules!.schedules.get(id)!));

/** Sessions the Schedule started. */
export const startedBy = (id: ScheduleId) =>
  Effect.map(
    Effect.flatMap(EventStore, (store) => store.model),
    (model) =>
      [...model.sessions.values()].filter(
        ({ session: { starter } }) =>
          Predicate.isTagged(starter, "Schedule") && starter.scheduleId === id
      )
  );
