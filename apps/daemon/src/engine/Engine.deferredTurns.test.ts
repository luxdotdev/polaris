import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Command,
  CommandId,
  DomainEvent,
  SessionId,
  SessionPlacement,
  TurnId,
  TurnItem,
  TurnTrigger,
  WorktreeSetupRun,
  ConstellationId,
  TaskId,
} from "@polaris/protocol";
import { Deferred, Duration, Effect, Layer, Stream } from "effect";
import { Checkpoints } from "../services.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import type { ReadModel } from "../store/model.ts";
import { EventStore, LiveItem } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import { decideSession } from "./session.ts";
import { abstractEvent } from "../verification/engine.reference.testing.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
  type FakeDriver,
} from "./testing.ts";

const S = SessionId.make("s1");

const AUTO = TurnId.make("native-input");

type TraceCommands = Record<string, { device: string; command: Command }>;

const dispatch = (command: Command, commands?: TraceCommands) =>
  Effect.flatMap(Engine, (engine) => {
    const commandId = CommandId.make(
      Command.guards.StartSession(command) ? `setup-s1-${cid()}` : cid()
    );

    if (commands !== undefined) commands[commandId] = { device: "mac", command };

    return engine.dispatch({ commandId, command, deviceLabel: "test" });
  });

const trace = (store: EventStore["Service"], label: string, commands: TraceCommands) =>
  Effect.gen(function* () {
    const directory = process.env.POLARIS_TRACE_DIR;

    if (directory === undefined) return;
    const model = yield* store.model;
    const events = yield* store.readEvents({ after: 0, upTo: model.sequence, sessionId: S });
    yield* Effect.promise(() =>
      Bun.write(
        join(directory, `deferred-${label}.json`),
        JSON.stringify({
          log: events.map(abstractEvent),
          commands,
          restarts: [],
        })
      )
    );
  });

const send = (prompt: string, commands?: TraceCommands) =>
  dispatch(Command.cases.SendTurn.make({ sessionId: S, prompt, attachments: [] }), commands);

const ended = (turnId: TurnId) =>
  HarnessEvent.TurnEnded({ turnId, status: "completed", error: null });

const startAutonomous = (
  driver: FakeDriver,
  options?: { guardMs?: number; commands?: TraceCommands }
) =>
  Effect.gen(function* () {
    const { guardMs, commands } = options ?? {};
    yield* dispatch(
      Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }),
      commands
    );
    const model = yield* waitFor((m) => m.workspaces.size > 0, guardMs, "Workspace registered");
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId: S,
        workspaceId: [...model.workspaces.keys()][0]!,
        harness: "codex",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "go",
        attachments: [],
      }),
      commands
    );
    yield* waitUntil(() => driver.latest(S)?.turns.length === 1, guardMs, "first Turn sent");
    const harness = driver.latest(S)!;
    harness.emit(ended(harness.turns[0]!.turnId));
    yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle", guardMs, "first Turn ended");
    harness.emit(
      HarnessEvent.TurnStarted({
        turnId: AUTO,
        prompt: null,
        trigger: TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [] }),
      })
    );
    yield* waitFor(
      (m) => m.sessions.get(S)?.turns.some((t) => t.id === AUTO) === true,
      guardMs,
      "native Turn started"
    );

    return harness;
  });

test("filtered wait survives unrelated traffic; Interrupt runs while the native end is pending", async () => {
  const guardMs = 15_000;
  const registered = Deferred.makeUnsafe<(item: LiveItem) => boolean>();
  const driver = makeFakeDriver("codex", { onInterrupt: () => [ended(AUTO)] });
  let attempts = 0;
  const open = driver.driver.open;

  const declining = {
    ...driver,
    driver: {
      ...driver.driver,
      open: (options: Parameters<typeof open>[0]) =>
        open(options).pipe(
          Effect.map((session) => ({
            ...session,
            steerTurn: () =>
              Effect.sync(() => {
                attempts++;

                return false;
              }),
          }))
        ),
    },
  };

  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const harness = yield* startAutonomous(driver, { guardMs });
      const initialTurnId = harness.turns[0]!.turnId;
      const { sequence } = yield* store.model;

      const earlierEnd = (yield* store.readEvents({ after: 0, upTo: sequence, sessionId: S })).find(
        ({ event }) => DomainEvent.guards.TurnEnded(event) && event.turn.id === initialTurnId
      );

      if (earlierEnd === undefined) throw new Error("Missing the first Turn's committed end");

      const subscribers = yield* store.subscriberCount;
      yield* send("next");
      const filter = yield* Deferred.await(registered);
      expect(filter(LiveItem.Event({ envelope: earlierEnd, sessionId: S }))).toBe(false);
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed(
            Array.from({ length: 5000 }, (_, i) =>
              DomainEvent.cases.TurnItemCompleted.make({
                sessionId: S,
                turnId: AUTO,
                subagentId: null,
                item: TurnItem.cases.AssistantMessage.make({
                  id: `traffic:${i}`,
                  text: "progress",
                }),
              })
            )
          ),
      });

      for (let i = 0; i < 5000; i++)
        yield* store.publishEphemeral(
          LiveItem.Delta({
            sessionId: S,
            turnId: AUTO,
            itemId: "delta",
            subagentId: null,
            field: "text",
            text: "x",
          })
        );
      expect(yield* store.subscriberCount).toBe(subscribers + 1);
      expect(attempts).toBe(1);
      expect(harness.turns).toHaveLength(1);
      yield* dispatch(Command.cases.Interrupt.make({ sessionId: S }));
      yield* waitUntil(() => harness.interrupts === 1, guardMs, "Interrupt reached the Harness");
      yield* waitUntil(() => harness.turns.length === 2, guardMs, "deferred Turn sent");
      expect(harness.turns[1]!.prompt).toBe("next");
      expect(harness.turns[1]!.turnId).not.toBe(AUTO);
      harness.emit(ended(harness.turns[1]!.turnId));
      yield* waitFor(
        (m) => m.sessions.get(S)?.session.state === "idle",
        guardMs,
        "deferred Turn ended"
      );
    }).pipe(
      Effect.timeoutOrElse({
        duration: guardMs,
        orElse: () =>
          Effect.die(new Error("Deferred Turn did not finish after filtered wait and Interrupt")),
      }),
      Effect.provide(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [declining],
          subscriberCapacity: 8,
          wrapStore: (store) => ({
            ...store,
            subscribe: (options) => {
              const subscription = store.subscribe(options);
              const filter = options?.filter;

              return options?.sessionId === S && filter !== undefined && attempts > 0
                ? subscription.pipe(Effect.tap(() => Deferred.succeed(registered, filter)))
                : subscription;
            },
          }),
        })
      )
    )
  );
}, 20_000);

const isCompletedItem = (item: LiveItem): item is Extract<LiveItem, { readonly _tag: "Event" }> =>
  LiveItem.$is("Event")(item) && DomainEvent.guards.TurnItemCompleted(item.envelope.event);

test.each(["archived", "setup"])(
  "a queued input refused by %s is recorded and streamed",
  async (state) => {
    const commands: TraceCommands = {};
    const entered = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    const driver = makeFakeDriver("codex");

    const checkpoints = Layer.succeed(Checkpoints)({
      capture: ({ turnId, label }) =>
        turnId === AUTO && label === "before"
          ? Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as(null)
            )
          : Effect.succeed(null),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const harness = yield* startAutonomous(driver, { commands });
        const subscribers = yield* store.subscriberCount;
        yield* send("keep this prompt", commands);
        yield* Deferred.await(entered);
        expect(yield* store.subscriberCount).toBe(subscribers);
        const live = yield* store.subscribe({ sessionId: S });

        harness.emit(ended(AUTO));
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");

        if (state === "archived")
          yield* dispatch(
            Command.cases.ArchiveSession.make({ sessionId: S, deleteMergedBranch: false }),
            commands
          );
        else
          yield* store.commit({
            commandId: null,
            decide: (model) =>
              Effect.succeed(
                decideSession(model.sessions.get(S), {
                  type: "session.setup",
                  setup: WorktreeSetupRun.make({
                    id: "setup",
                    constellationId: ConstellationId.make("c"),
                    taskId: TaskId.make("A"),
                    command: "bun install",
                    cwd: "/tmp",
                    status: "running",
                    output: "",
                    exitCode: null,
                    startedAt: "2026-10-03T00:00:00.000Z",
                    endedAt: null,
                  }),
                }).events
              ),
          });
        yield* Deferred.succeed(release, undefined);
        yield* waitUntil(() => harness.closed || state === "setup");

        const streamed = yield* live.pipe(
          Stream.filter(isCompletedItem),
          Stream.take(2),
          Stream.runCollect
        );

        const model = yield* store.model;
        const record = model.sessions.get(S)!;
        const events = yield* store.readEvents({ after: 0, upTo: model.sequence, sessionId: S });
        const items = events.filter((e) => DomainEvent.guards.TurnItemCompleted(e.event));
        expect(streamed.map((item) => item.envelope)).toEqual(items);

        const recordedItems = items.flatMap((envelope) =>
          DomainEvent.guards.TurnItemCompleted(envelope.event) ? [envelope.event] : []
        );

        expect(recordedItems.map((event) => event.turnId)).toEqual([AUTO, AUTO]);
        expect(
          recordedItems.flatMap((event) =>
            TurnItem.guards.UserMessage(event.item) ? [event.item.text] : []
          )
        ).toEqual(["keep this prompt"]);

        const errors = recordedItems.flatMap((event) =>
          TurnItem.guards.Error(event.item) ? [event.item.message] : []
        );

        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain(state === "archived" ? "Archived" : "setup is still running");
        expect(record.turns).toHaveLength(2);
        expect(harness.turns).toHaveLength(1);
        yield* trace(store, state, commands);
      }).pipe(
        Effect.scoped,
        Effect.timeout(Duration.seconds(15)),
        Effect.ensuring(Deferred.succeed(release, undefined)),
        Effect.provide(
          engineLayer({
            filename: join(tempDir(), "state.sqlite"),
            fakes: makeFakes(),
            drivers: [driver],
            checkpoints,
          })
        )
      )
    );
  },
  20_000
);

test("a second accepted prompt waits after successful steering and gets its own user Turn", async () => {
  const commands: TraceCommands = {};
  const driver = makeFakeDriver("codex");

  await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* startAutonomous(driver, { commands });
      yield* send("first", commands);
      yield* waitUntil(() => harness.turns.length === 2);
      yield* send("second", commands);
      expect(harness.turns[1]?.prompt).toBe("first");
      expect(harness.turns[1]!.turnId).toBe(AUTO);
      harness.emit(ended(AUTO));
      yield* waitUntil(() => harness.turns.length === 3);
      expect(harness.turns[2]!.prompt).toBe("second");
      expect(harness.turns[2]!.turnId).not.toBe(AUTO);
      harness.emit(ended(harness.turns[2]!.turnId));

      const model = yield* waitFor(
        (m) =>
          m.sessions.get(S)?.turns.at(-1)?.id === harness.turns[2]!.turnId &&
          m.sessions.get(S)?.session.state === "idle"
      );

      expect(model.sessions.get(S)!.turns.at(-1)?.trigger).toBeNull();
      const store = yield* EventStore;
      const events = yield* store.readEvents({ after: 0, upTo: model.sequence, sessionId: S });

      const nativeEnd = events.find(
        ({ event }) => DomainEvent.guards.TurnEnded(event) && event.turn.id === AUTO
      );

      const secondStart = events.find(
        ({ event }) =>
          DomainEvent.guards.TurnStarted(event) && event.turn.id === harness.turns[2]!.turnId
      );

      expect(nativeEnd?.sequence ?? Infinity).toBeLessThan(secondStart?.sequence ?? -Infinity);
      expect(harness.turns.map((turn) => turn.prompt)).toEqual(["go", "first", "second"]);
      yield* trace(store, "ordered", commands);
    }).pipe(
      Effect.timeout(Duration.seconds(15)),
      Effect.provide(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [driver],
        })
      )
    )
  );
}, 20_000);

test.each(["archived", "deleted", "exited"])(
  "%s releases a pending wait and visibly refuses every queued prompt",
  async (terminal) => {
    const commands: TraceCommands = {};
    const driver = makeFakeDriver("codex");
    const open = driver.driver.open;

    const declining = {
      ...driver,
      driver: {
        ...driver.driver,
        open: (options: Parameters<typeof open>[0]) =>
          open(options).pipe(
            Effect.map((session) => ({
              ...session,
              steerTurn: () => Effect.succeed(false),
            }))
          ),
      },
    };

    const closed = Deferred.makeUnsafe<void>();
    const waiting = Deferred.makeUnsafe<void>();
    const released = Deferred.makeUnsafe<void>();
    let deleted = false;

    const withoutSession = (model: ReadModel): ReadModel =>
      deleted
        ? { ...model, sessions: new Map([...model.sessions].filter(([id]) => id !== S)) }
        : model;

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const harness = yield* startAutonomous(driver, { commands });
        const subscribers = yield* store.subscriberCount;
        const live = yield* store.subscribe({ sessionId: S });
        yield* send("queued first", commands);
        yield* Deferred.await(waiting);
        expect(yield* store.subscriberCount).toBe(subscribers + 2);
        yield* send("queued second", commands);
        yield* send("queued third", commands);

        if (terminal === "archived") {
          // A retained waiter must also release for archived records imported from older logs.
          yield* store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.SessionStateChanged.make({
                  sessionId: S,
                  state: "archived",
                  reason: null,
                }),
              ]),
          });
        } else if (terminal === "exited") {
          harness.emit(HarnessEvent.Exited({ error: "Fixture process exited" }));
        } else {
          deleted = true;
          yield* Deferred.succeed(closed, undefined);
        }

        yield* live.pipe(
          Stream.filter(isCompletedItem),
          Stream.filter(
            ({ envelope }) =>
              DomainEvent.guards.TurnItemCompleted(envelope.event) &&
              !envelope.event.item.id.startsWith("failure:")
          ),
          Stream.take(6),
          Stream.runDrain
        );
        const model = yield* store.model;

        const items = (yield* store.readEvents({
          after: 0,
          upTo: model.sequence,
          sessionId: S,
        })).map((e) => e.event);

        const refused = items
          .filter(DomainEvent.guards.TurnItemCompleted)
          .filter((e) => !e.item.id.startsWith("failure:"));

        expect(
          refused.flatMap((e) => (TurnItem.guards.UserMessage(e.item) ? [e.item.text] : []))
        ).toEqual(["queued first", "queued second", "queued third"]);
        expect(
          refused.flatMap((e) => (TurnItem.guards.Error(e.item) ? [e.item.message] : []))
        ).toHaveLength(3);
        expect(
          items
            .filter(DomainEvent.guards.TurnItemCompleted)
            .flatMap((e) => (e.item.id.startsWith("failure:") ? [e.item] : []))
        ).toHaveLength(terminal === "exited" ? 1 : 0);
        expect(harness.turns).toHaveLength(1);
        expect(driver.sessions).toHaveLength(1);
        yield* Deferred.await(released);
        expect(yield* store.subscriberCount).toBe(subscribers + 1);

        if (terminal === "exited") yield* trace(store, "exited", commands);
      }).pipe(
        Effect.scoped,
        Effect.timeout(Duration.seconds(15)),
        Effect.provide(
          engineLayer({
            filename: join(tempDir(), "state.sqlite"),
            fakes: makeFakes(),
            drivers: [declining],
            wrapStore: (store) => ({
              ...store,
              model: store.model.pipe(Effect.map(withoutSession)),
              commit: (options) =>
                store.commit({
                  ...options,
                  decide: (model) => options.decide(withoutSession(model)),
                }),
              subscribe: (options) => {
                const subscription = store.subscribe(options);

                if (options?.sessionId !== S || options.filter === undefined) return subscription;

                // Register first so the real unsubscribe finalizer runs before this signal.
                return Effect.addFinalizer(() => Deferred.succeed(released, undefined)).pipe(
                  Effect.andThen(subscription),
                  Effect.tap(() => Deferred.succeed(waiting, undefined)),
                  Effect.map((feed) => feed.pipe(Stream.interruptWhen(Deferred.await(closed))))
                );
              },
            }),
          })
        )
      )
    );
  },
  20_000
);
