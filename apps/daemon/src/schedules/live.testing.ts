/** The live scheduler over a real Engine, fake Harnesses and a TestClock, for its tests. */
import { join } from "node:path";
import {
  Command,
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
  waitFor,
  waitUntil,
} from "../engine/testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { type Actor, userActor } from "../transport/actor.ts";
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
  readonly policy?: Layer.Layer<ScheduleAuthorityPolicy>;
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
  const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));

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
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");
  });

/** The Harness ends the Turn it was last handed in `sessionId`. */
export const endTurn = (driver: FakeDriver, sessionId: SessionId) =>
  Effect.gen(function* () {
    yield* waitUntil(() => (driver.latest(sessionId)?.turns.length ?? 0) > 0, 2000, "a Turn");
    const harness = driver.latest(sessionId)!;
    harness.emit(
      HarnessEvent.TurnEnded({
        turnId: harness.turns.at(-1)!.turnId,
        status: "completed",
        error: null,
      })
    );
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state !== "working");
  });

/** The Harness ends its Turn and is handed the queued one. */
export const nextTurn = (driver: FakeDriver, sessionId: SessionId) =>
  Effect.gen(function* () {
    const harness = driver.latest(sessionId)!;
    const handed = harness.turns.length;
    harness.emit(
      HarnessEvent.TurnEnded({
        turnId: harness.turns.at(-1)!.turnId,
        status: "completed",
        error: null,
      })
    );
    yield* waitUntil(() => harness.turns.length === handed + 1, 2000, "the queued Turn");
  });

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

/** Waits until the Schedule's last firing is the one at `scheduledFor`. */
export const firedAt = (id: ScheduleId, scheduledFor: string) =>
  waitFor(
    (m) => m.schedules?.schedules.get(id)?.lastFiring?.scheduledFor === scheduledFor,
    2000,
    `a firing for ${scheduledFor}`
  ).pipe(Effect.map((m) => m.schedules!.schedules.get(id)!));

/** The Schedule once the firing for `scheduledFor` is handed to the Engine and not yet settled. */
export const handedOffAt = (id: ScheduleId, scheduledFor: string) =>
  waitFor(
    (m) =>
      m.schedules?.schedules.get(id)?.pending.some((h) => h.scheduledFor === scheduledFor) ?? false,
    2000,
    `a handoff for ${scheduledFor}`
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
