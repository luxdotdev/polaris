import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor,
  Command,
  DomainEvent,
  SessionId,
  SessionPlacement,
  SHARED_MEMORY_LIMITS,
  SharedMemoryError,
  Starter,
  TurnItem,
  type TurnId,
} from "@polaris/protocol";
import { Deferred, Effect, Layer } from "effect";
import { engineDeliveryLayer } from "../constellation/delivery/engine.ts";
import {
  send as sendCommitted,
  session as constellationSession,
  WORKER,
} from "../constellation/delivery/testing.ts";
import { recoverAttempt, RECOVERY_PROMPT } from "../constellation/recovery.ts";
import { ConstellationOwner } from "../constellation/runtime.ts";
import { SharedMemoryEligibility } from "../sharedMemory/eligibility.ts";
import { SharedMemory } from "../sharedMemory/service.ts";
import { startupMemory } from "../harness/sharedMemoryBrief.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import { CID, draft, HOST, planned } from "./constellation.testing.ts";
import { recoveryCandidates, recoverSession } from "./recovery.constellation.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "./testing.ts";

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const register = Effect.gen(function* () {
  const repo = fakeRepo();
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));

  const model = yield* waitFor((current) =>
    [...current.workspaces.values()].some((w) => w.path === repo)
  );

  return [...model.workspaces.values()].find((w) => w.path === repo)!.id;
});

const refusal = () =>
  new SharedMemoryError({ reason: "ineligible", message: "private", fix: "none" });

const world = (
  markdown: string,
  options: {
    readonly beforeExposure?: Effect.Effect<void, SharedMemoryError> | undefined;
    readonly enabled?: boolean;
    readonly harness?: "codex" | "fx" | undefined;
    readonly canAttachSharedMemory?: boolean | undefined;
    readonly beforeFirstDelivery?: Effect.Effect<void>;
  } = {}
) => {
  const driver = makeFakeDriver(options.harness ?? "codex", { onTurn: completesTurns() });

  const received = new Map<TurnId, string>();
  let reads = 0;
  let currentMarkdown = markdown;
  let enabled = options.enabled !== false;

  const port = {
    ...driver,
    driver: {
      ...driver.driver,
      canAttachSharedMemory: Effect.succeed(options.canAttachSharedMemory !== false),
      open: (open: Parameters<typeof driver.driver.open>[0]) =>
        Effect.map(driver.driver.open(open), (session) => {
          const memory = startupMemory(open);

          return {
            ...session,
            sendTurn: (
              turn: Parameters<typeof session.sendTurn>[0],
              delivery?: Parameters<typeof session.sendTurn>[1]
            ) => {
              const read = memory.take(turn.turnId, turn.admitsStartupMemory);

              return Effect.gen(function* () {
                if (memory.enabled && options.beforeFirstDelivery !== undefined)
                  yield* options.beforeFirstDelivery;
                const brief = yield* read;

                if (brief !== undefined) received.set(turn.turnId, brief);
                yield* session.sendTurn(turn, delivery);
              });
            },
          };
        }),
    },
  };

  const unused = () => Effect.die("unexpected Shared Memory call");

  const memory = Layer.succeed(SharedMemory)({
    search: unused,
    read: unused,
    create: unused,
    revise: unused,
    forget: unused,
    applyApproved: unused,
    brief: () =>
      Effect.sync(() => {
        reads += 1;

        return { markdown: currentMarkdown };
      }),
  });

  const eligibility = Layer.effect(SharedMemoryEligibility)(
    Effect.gen(function* () {
      const { memoryPrivacy, model } = yield* EventStore;
      memoryPrivacy.bindShares(Effect.succeed([]));

      return SharedMemoryEligibility.of({
        forMutation: () => () => refusal(),
        forSession: (sessionId) =>
          Effect.gen(function* () {
            const session = (yield* model).sessions.get(sessionId)?.session;

            if (!enabled || session === undefined) return yield* refusal();

            return { sessionId, workspaceId: session.workspaceId, sourceTurn: null };
          }),
        recordExposure: (id) =>
          memoryPrivacy.serialize(
            (options.beforeExposure ?? Effect.void).pipe(
              Effect.andThen(memoryPrivacy.recordExposure(id))
            )
          ),
      });
    })
  );

  return {
    driver,
    received,
    replaceBrief: (text: string) => {
      currentMarkdown = text;
    },
    disable: () => {
      enabled = false;
    },
    reads: () => reads,
    layer: engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      fakes: makeFakes(),
      drivers: [port],
      sharedMemory: Layer.merge(eligibility, memory),
    }),
  };
};

const start = (
  sessionId: SessionId,
  remote?: { clientId: string; name: string },
  harness: "codex" | "fx" = "codex"
) =>
  Effect.gen(function* () {
    const workspaceId = yield* register;

    const command = Command.cases.StartSession.make({
      sessionId,
      workspaceId,
      harness,
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "supervised",
      model: null,
      effort: null,
      prompt: "First question",
      attachments: [],
    });

    if (remote === undefined) return yield* dispatch(command);

    return yield* (yield* Engine).dispatch({
      commandId: cid(),
      command,
      deviceLabel: remote.name,
      actor: Actor.cases.RemoteAgent.make(remote),
      starter: Starter.cases.RemoteAgent.make(remote),
    });
  });

const send = (sessionId: SessionId) =>
  dispatch(
    Command.cases.SendTurn.make({
      sessionId,
      prompt: "Next question",
      attachments: [],
    })
  );

const idle = (sessionId: SessionId) =>
  waitFor((model) => model.sessions.get(sessionId)?.session.state === "idle");

test("a fresh Harness receives the exact bounded brief only after its fence and never on reopen", async () => {
  const id = SessionId.make("fresh");
  const markdown = "m".repeat(SHARED_MEMORY_LIMITS.brief);
  const reached = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void>();

  const { layer, driver, reads, received } = world(markdown, {
    beforeExposure: Deferred.succeed(reached, undefined).pipe(
      Effect.andThen(Deferred.await(release))
    ),
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const { memoryPrivacy } = yield* EventStore;
      expect(reads()).toBe(0);
      yield* start(id);
      yield* Deferred.await(reached).pipe(Effect.timeout("1 second"));
      expect(received.size).toBe(0);
      expect(memoryPrivacy.exposed(id)).toBe(false);
      yield* Deferred.succeed(release, undefined);
      const first = yield* idle(id);
      expect(memoryPrivacy.exposed(id)).toBe(true);
      expect([...received.values()]).toEqual([markdown]);
      expect(driver.latest(id)?.turns[0]?.prompt).toBe("First question");
      expect(first.sessions.get(id)?.turns[0]?.prompt).toBe("First question");

      const engine = yield* Engine;
      yield* engine.prepareForRestart;
      yield* send(id);
      yield* idle(id);
      expect(driver.latest(id)?.options.resumeCursor).toBe("cursor-1");
      expect(driver.latest(id)?.options.sharedMemoryStartup).toBeUndefined();
      expect(reads()).toBe(1);
    }).pipe(Effect.provide(layer))
  );
});

test.each([
  { name: "off", markdown: "private", enabled: false, reads: 0 },
  { name: "empty", markdown: "", enabled: true, reads: 1 },
  { name: "lookup-only fx", harness: "fx" as const, markdown: "fixture", enabled: true, reads: 0 },
  { name: "older CLI", canAttachSharedMemory: false, markdown: "fixture", enabled: true, reads: 0 },
  {
    name: "oversized",
    markdown: "x".repeat(SHARED_MEMORY_LIMITS.brief + 1),
    enabled: true,
    reads: 1,
  },
  { name: "refused before delivery", markdown: "private", enabled: true, refuse: true, reads: 1 },
])("startup leaves the session unfenced: $name", async (scenario) => {
  const id = SessionId.make("omit");

  const { layer, received, reads } = world(scenario.markdown, {
    enabled: scenario.enabled,
    harness: scenario.harness,
    canAttachSharedMemory: scenario.canAttachSharedMemory,
    beforeExposure: scenario.refuse === true ? Effect.fail(refusal()) : undefined,
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* start(id, undefined, scenario.harness);
      yield* idle(id);
      expect(received.size).toBe(0);
      expect((yield* EventStore).memoryPrivacy.exposed(id)).toBe(false);
      expect(reads()).toBe(scenario.reads);
    }).pipe(Effect.provide(layer))
  );
});

test.each(["edited", "disabled", "stopped"] as const)(
  "startup evaluates the live snapshot after open (%s)",
  async (outcome) => {
    const id = SessionId.make("memory-live-delivery");
    const entered = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();

    const fixture = world("original fixture", {
      beforeFirstDelivery: Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(release))
      ),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* start(id);
        yield* Deferred.await(entered).pipe(Effect.timeout("1 second"));
        expect(fixture.reads()).toBe(0);

        if (outcome === "disabled") fixture.disable();

        if (outcome === "edited") fixture.replaceBrief("updated fixture");

        if (outcome === "stopped") {
          yield* dispatch(Command.cases.Interrupt.make({ sessionId: id }));
          yield* waitFor((model) => model.sessions.get(id)?.turns[0]?.interruptRequestedAt != null);
        }

        yield* Deferred.succeed(release, undefined);
        yield* idle(id);
        expect([...fixture.received.values()]).toEqual(
          outcome === "edited" ? ["updated fixture"] : []
        );
        expect((yield* EventStore).memoryPrivacy.exposed(id)).toBe(outcome === "edited");
      }).pipe(Effect.provide(fixture.layer))
    );
  }
);

test("an unfenced committed Fork cannot pick up a parent's reply recorded after exposure", async () => {
  const parent = SessionId.make("parent");
  const child = SessionId.make("child");
  const { layer, driver } = world("");

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* start(parent);
      const model = yield* idle(parent);
      const turnId = model.sessions.get(parent)!.turns[0]!.id;
      yield* dispatch(
        Command.cases.ForkSession.make({
          sessionId: child,
          fromSessionId: parent,
          fromTurnId: turnId,
          harness: "codex",
          model: null,
          effort: null,
        })
      );
      const store = yield* EventStore;
      yield* store.memoryPrivacy.serialize(store.memoryPrivacy.recordExposure(parent));
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.TurnItemCompleted.make({
              sessionId: parent,
              turnId,
              item: TurnItem.cases.AssistantMessage.make({
                id: "late-reply",
                text: "A private lesson arrived after the Fork was committed.",
              }),
              subagentId: null,
            }),
          ]),
      });
      yield* send(child);
      yield* idle(child);
      const prompt = driver.latest(child)?.turns[0]?.prompt;
      expect(prompt).toContain("re: First question");
      expect(prompt).not.toContain("A private lesson arrived");
      expect(store.memoryPrivacy.exposed(child)).toBe(false);
    }).pipe(Effect.provide(layer))
  );
});

test("a Host-local Harness started by a Remote Agent is not eligible for the private startup brief", async () => {
  const id = SessionId.make("remote-start");
  const { layer, driver, reads } = world("a private workspace lesson");

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* start(id, { clientId: "remote-app", name: "Remote" });
      yield* idle(id);
      expect(reads()).toBe(0);
      expect(driver.latest(id)?.options.sharedMemoryStartup).toBeUndefined();
      expect((yield* EventStore).memoryPrivacy.exposed(id)).toBe(false);
    }).pipe(Effect.provide(layer))
  );
});

test("automatic Continue of a cursorless first Worker Turn does not receive a startup brief", async () => {
  const { layer, driver, reads } = world("a private lesson that recovery must not load");

  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.SessionCreated.make({ session: constellationSession(WORKER) }),
            DomainEvent.cases.ConstellationStarted.make({
              constellationId: CID,
              revision: 0,
              constellation: planned().graph,
            }),
            DomainEvent.cases.AttemptStarted.make({
              constellationId: CID,
              revision: 1,
              attempt: draft(undefined, "a-first", WORKER),
            }),
          ]),
      });
      yield* sendCommitted(WORKER, "First work");
      yield* recoverSession({ store }, WORKER, "restart", new Date().toISOString());
      const recovered = yield* store.model;
      const [candidate] = recoveryCandidates(recovered);
      expect(candidate?.sessionId).toBe(WORKER);
      expect(recovered.sessions.get(WORKER)?.turns[0]).toMatchObject({
        index: 0,
        status: "interrupted",
      });
      expect(recovered.sessions.get(WORKER)?.session.harnessCursor).toBeNull();

      yield* recoverAttempt(candidate!).pipe(Effect.provideService(ConstellationOwner, HOST));
      yield* idle(WORKER);
      expect(driver.latest(WORKER)?.turns[0]?.prompt).toContain(RECOVERY_PROMPT);
      expect(driver.latest(WORKER)?.options.sharedMemoryStartup).toBeUndefined();
      expect(store.memoryPrivacy.exposed(WORKER)).toBe(false);
      expect(reads()).toBe(0);
    }).pipe(Effect.provide(engineDeliveryLayer.pipe(Layer.provideMerge(layer))))
  );
});
