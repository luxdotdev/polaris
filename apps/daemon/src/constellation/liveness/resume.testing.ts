import { join } from "node:path";
import { expect } from "bun:test";
import {
  Command,
  CommandId,
  type ConstellationId,
  DomainEvent,
  PlanOperation,
  SessionId,
  TaskId,
  type TurnId,
  WorkerPlacement,
  Workspace,
  type Attempt,
  type TaskDefinition,
} from "@polaris/protocol";
import { Clock, Duration, Effect, Exit, Layer, Scope, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { AT, C, CID, LEAD, WS, ctx, draft } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { Engine } from "../../engine/Engine.ts";
import { decideSession } from "../../engine/session.ts";
import { engineLayer, fakeEngineParts, tempDir, waitFor, waitUntil } from "../../engine/testing.ts";
import { HarnessEvent, type TurnInput } from "../../harness/HarnessDriver.ts";
import { EventStore } from "../../store/EventStore.ts";
import { session } from "../delivery/testing.ts";
import { newTurn } from "../delivery/turns.ts";
import { decideConstellationJournal } from "../journal.ts";

export const worker = draft(TaskId.make("S1-1"), "seat", SessionId.make("pair-worker"));

export const RESET_MS = 60_000;

export const resetAt = new Date(RESET_MS).toISOString();

export const seed = Effect.fnUntraced(function* (id: SessionId) {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: Workspace.make({
            id: WS,
            path: "/tmp",
            name: "test",
            isGitRepo: false,
            worktreeRoot: "/tmp/worktrees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        ...decideSession(undefined, { type: "session.fork", session: session(id, "claude") })
          .events,
      ]),
  });
});

export const plan = Effect.fnUntraced(function* (
  taskDefinition: TaskDefinition,
  leadSessionId: SessionId = LEAD,
  constellationId: ConstellationId = CID
) {
  const store = yield* EventStore;

  const planned = decideConstellation(
    undefined,
    C.Plan.make({
      constellationId,
      start: { workspaceId: WS, leadSessionId, name: "seats" },
      operations: [PlanOperation.cases.Add.make({ task: taskDefinition })],
    }),
    ctx()
  );

  yield* store.commit({ commandId: null, decide: () => Effect.succeed(planned.events) });
});

export const assign = Effect.fnUntraced(function* (
  attempt: Attempt,
  constellationId: ConstellationId = CID
) {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) => {
      const decision = decideConstellation(
        model.constellations.get(constellationId),
        C.Dispatch.make({
          constellationId,
          tasks: [
            {
              taskId: attempt.taskId,
              worker: WorkerPlacement.cases.Existing.make({ sessionId: attempt.sessionId }),
            },
          ],
        }),
        ctx({ attempts: [attempt] })
      );

      expect(decision.rejection).toBeNull();

      return Effect.succeed(decision.events);
    },
  });
});

export const settle = Effect.fnUntraced(function* (attempt: Attempt) {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed(
        decideConstellationJournal(
          model.constellations.get(CID)!,
          { type: "settle", attemptId: attempt.id, outcome: "lost", reason: "stopped" },
          ctx()
        ).events
      ),
  });
});

const begin = Effect.fnUntraced(function* (id: SessionId, attempt?: Attempt) {
  const store = yield* EventStore;
  const record = (yield* store.model).sessions.get(id)!;

  const turn = newTurn(
    record.session,
    "Check the parser",
    new Date().toISOString(),
    attempt === undefined ? `${id}:lead-brief` : `${attempt.id}:start`
  );

  yield* store.commit({
    internalReceipt: attempt === undefined ? undefined : "startup",
    commandId: CommandId.make(turn.id),
    decide: () => Effect.succeed(decideSession(record, { type: "turn.send", turn }).events),
  });
  yield* (yield* Engine).runCommittedTurn(turn, turn.prompt);

  return turn.id;
});

export const ownerCommand = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: CommandId.make(command._tag), command, deviceLabel: "test" })
  );

export type WrapStore = (store: EventStore["Service"]) => EventStore["Service"];

type BeforeSend = (input: TurnInput) => Effect.Effect<void>;

const makeFixture = Effect.fnUntraced(function* (wrapStore?: WrapStore, beforeSend?: BeforeSend) {
  const clock = yield* TestClock.make();
  const { driver, fakes } = fakeEngineParts("claude");
  const filename = join(tempDir(), "state.sqlite");
  const slots = yield* Semaphore.make(1);
  let armed = false;
  let held = 0;
  let grants = 0;
  let requests = 0;

  const timed = {
    ...clock,
    sleep: (delay: Duration.Duration) => {
      if (Duration.toMillis(delay) === RESET_MS) armed = true;

      return clock.sleep(delay);
    },
  };

  const wire = driver.driver;

  const observed =
    beforeSend === undefined
      ? driver
      : {
          ...driver,
          driver: {
            ...wire,
            open: (options: Parameters<typeof wire.open>[0]) =>
              wire.open(options).pipe(
                Effect.map((session) => ({
                  ...session,
                  sendTurn: (input: TurnInput, delivery?: Parameters<typeof session.sendTurn>[1]) =>
                    beforeSend(input).pipe(Effect.andThen(session.sendTurn(input, delivery))),
                }))
              ),
          },
        };

  const build = Layer.build(
    engineLayer({
      filename,
      fakes,
      drivers: [observed],
      ...(wrapStore && { wrapStore }),
    }).pipe(Layer.provide(Layer.succeed(Clock.Clock)(timed)))
  );

  const acquire = () =>
    Effect.uninterruptibleMask((restore) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          requests++;
        }).pipe(
          Effect.andThen(restore(slots.take(1))),
          Effect.tap(() =>
            Effect.sync(() => {
              held++;
              grants++;
            })
          )
        ),
        () =>
          Effect.sync(() => {
            held--;
          }).pipe(Effect.andThen(slots.release(1)))
      )
    ).pipe(Effect.asVoid);

  const holdLimit = (id: SessionId, turnId: TurnId, resetsAt = resetAt) =>
    Effect.gen(function* () {
      driver.latest(id)!.emit(
        HarnessEvent.TurnEnded({
          turnId,
          status: "failed",
          error: "Usage limit reached",
          limit: { resetsAt },
        })
      );

      return yield* waitFor(
        (model) => model.sessions.get(id)?.turns.at(-1)?.status === "interrupted"
      );
    });

  return {
    clock,
    filename,
    driver,
    build,
    acquire,
    holdLimit,
    armed: () => armed,
    held: () => held,
    grants: () => grants,
    requests: () => requests,
    borrow: Effect.gen(function* () {
      const scope = yield* Scope.fork(yield* Scope.Scope);
      yield* Scope.provide(
        Effect.acquireRelease(slots.take(1), () => slots.release(1)),
        scope
      );

      return Scope.close(scope, Exit.void);
    }),
  };
});

export const fixture = makeFixture();

export const fixtureWith = makeFixture;

export type Fixture = Effect.Success<typeof fixture>;

export const run = <E>(
  scenario: (f: Fixture) => Effect.Effect<void, E, Scope.Scope | Engine | EventStore>,
  wrapStore?: WrapStore,
  beforeSend?: BeforeSend
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* makeFixture(wrapStore, beforeSend);
        const engine = yield* f.build;
        yield* scenario(f).pipe(Effect.provide(engine));
      })
    )
  );

export const openTurn = Effect.fnUntraced(function* (f: Fixture, id: SessionId, attempt?: Attempt) {
  const turnId = yield* begin(id, attempt);
  yield* waitUntil(() => f.driver.latest(id)?.turns.length === 1);

  return turnId;
});
