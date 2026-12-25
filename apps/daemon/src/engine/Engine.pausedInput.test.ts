/** Input waiting for, or sent into, the workers of a paused Constellation, through the Engine. */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor,
  Command,
  CommandId,
  Constellation,
  type ConstellationCommand,
  DomainEvent,
  HostId,
  PersonId,
  SessionId,
  SessionPlacement,
  SetConstellationStateAction,
  Share,
  SHARE_ROLE_GRANTS,
  ShareId,
  SharePerson,
  ShareTarget,
  TurnTrigger,
  WorkerPlacement,
} from "@polaris/protocol";
import { Effect, Layer, Predicate, Struct, SubscriptionRef } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { ShareBook } from "../shares/identities.ts";
import { EventStore } from "../store/EventStore.ts";
import { queueOf } from "../store/queuedTurns.ts";
import {
  assistant,
  childEvents,
  finish,
  launchChild,
  PARENT,
  respond,
  startParent,
  testLayerFor,
} from "../subagents/delivery/reports.testing.ts";
import {
  A,
  apply,
  C,
  CID,
  ctx,
  dispatched,
  draft,
  LEAD,
  planned,
} from "./constellation.testing.ts";
import { decideConstellation } from "./constellation.ts";
import type { ConstellationContext } from "./constellation.inputs.ts";
import { Engine } from "./Engine.ts";
import { PairingBook } from "./queueAccess.ts";
import { registerStartupGraphs } from "./sessionBoundary.ts";
import {
  cid,
  engineLayer,
  type FakeDriver,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const S = SessionId.make("worker-session");

const OWNER = Actor.cases.Client.make({});

const person = new SharePerson({
  id: PersonId.make("person-ana"),
  login: "ana",
  name: "Ana",
  avatarUrl: null,
  commitEmail: null,
});

const share = new Share({
  id: ShareId.make("share-ana"),
  target: ShareTarget.cases.Session.make({ sessionId: S }),
  issuer: "https://accounts.example",
  person,
  role: "contributor",
  grant: SHARE_ROLE_GRANTS.contributor,
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2999-01-01T00:00:00.000Z",
  revokedAt: null,
});

const ana = Actor.cases.Teammate.make({
  shareId: share.id,
  personId: person.id,
  name: person.name,
});

const states = SetConstellationStateAction.cases;

const setState = (action: SetConstellationStateAction) =>
  C.SetState.make({ constellationId: CID, action });

const pause = setState(states.Pause.make({}));

const resume = setState(states.Resume.make({}));

const setup = () => {
  const driver = makeFakeDriver("claude", {
    onInterrupt: (session) => [
      HarnessEvent.TurnEnded({
        turnId: session.turns.at(-1)!.turnId,
        status: "interrupted",
        error: null,
      }),
    ],
  });

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [driver],
  }).pipe(
    Layer.provide(Layer.succeed(ShareBook)({ all: Effect.succeed([share]), bind: () => {} })),
    Layer.provide(Layer.succeed(PairingBook)({ all: Effect.succeed(null), bind: () => {} }))
  );

  return { driver, layer };
};

const dispatch = (command: Command, sender: { actor?: Actor; agentSessionId?: SessionId } = {}) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({
      commandId: cid("paused"),
      command,
      deviceLabel: "Laptop",
      actor: OWNER,
      agentAuthorized: sender.agentSessionId !== undefined,
      extensionGrant: sender.actor === undefined ? null : SHARE_ROLE_GRANTS.contributor,
      shareRole: sender.actor === undefined ? null : "contributor",
      ...sender,
    })
  );

const send = (prompt: string, sender: Parameters<typeof dispatch>[1] = {}) =>
  dispatch(
    Command.cases.SendTurn.make({ sessionId: S, prompt, attachments: [], queue: true }),
    sender
  );

/** Commits a Constellation command the way its service does, without its worktrees. */
const orchestrate = (command: ConstellationCommand, patch: Partial<ConstellationContext> = {}) =>
  Effect.flatMap(EventStore, (store) =>
    store.commit({
      commandId: null,
      decide: (model) =>
        Effect.sync(() => {
          const decision = decideConstellation(model.constellations.get(CID), command, ctx(patch));
          expect(decision.rejection).toBeNull();

          return decision.events;
        }),
    })
  );

/** The Attempt's worker has started, so its session takes input. */
const started = Effect.flatMap(EventStore, (store) =>
  store.commit({
    commandId: CommandId.make("a1:start"),
    internalReceipt: "startup",
    decide: () => Effect.succeed([]),
  })
);

const assign = (sessionId: SessionId) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const constellation = planned().graph;
    yield* store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.ConstellationStarted.make({
            constellation,
            constellationId: CID,
            revision: constellation.revision,
          }),
        ]),
    });
    yield* orchestrate(
      C.Dispatch.make({
        constellationId: CID,
        tasks: [{ taskId: A, worker: WorkerPlacement.cases.Existing.make({ sessionId }) }],
      }),
      { attempts: [draft(A, "a1", sessionId)] }
    );
    yield* started;
  });

const working = Effect.fnUntraced(function* (driver: FakeDriver) {
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
  const model = yield* waitFor((m) => m.workspaces.size > 0);
  yield* dispatch(
    Command.cases.StartSession.make({
      sessionId: S,
      workspaceId: [...model.workspaces.keys()][0]!,
      harness: "claude",
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "supervised",
      model: null,
      effort: null,
      prompt: "first",
      attachments: [],
    })
  );
  yield* waitUntil(() => driver.latest(S)?.turns.length === 1);
  yield* waitFor((m) => m.sessions.get(S)?.session.state === "working");
});

const queue = Effect.flatMap(EventStore, (store) =>
  Effect.map(store.model, (m) => queueOf(m.sessions.get(S)!).map((q) => [q.prompt, q.actor]))
);

const cancelled = Effect.gen(function* () {
  const store = yield* EventStore;
  const { sequence } = yield* store.model;
  const log = yield* store.readEvents({ after: 0, upTo: sequence, sessionId: S });

  return log.flatMap(({ event }) =>
    DomainEvent.guards.QueuedTurnCancelled(event) ? [event.reason] : []
  );
});

const ownedElsewhere = (graph: Constellation) =>
  Constellation.make(Struct.assign(graph, { hostId: HostId.make("owner-host") }));

const HELD =
  'Constellation "Build" is paused: only the owner can send its workers input. Try again once it resumes.';

const prompts = (driver: FakeDriver) => driver.latest(S)!.turns.map((turn) => turn.prompt);

const endTurn = (driver: FakeDriver) =>
  Effect.sync(() =>
    driver.latest(S)!.emit(
      HarnessEvent.TurnEnded({
        turnId: driver.latest(S)!.turns.at(-1)!.turnId,
        status: "completed",
        error: null,
      })
    )
  );

test.each([
  ["the Turn in flight ends", false],
  ["the owner resumes an interrupted queue", true],
] as const)(
  "only the owner's queued Turn starts in a paused worker when %s",
  async (_, resumed) => {
    const { driver, layer } = setup();
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* working(driver);
        yield* assign(S);
        yield* send("from Ana", { actor: ana });
        yield* send("from the Lead", { agentSessionId: LEAD });
        yield* send("from the owner");
        expect(yield* queue).toEqual([
          ["from Ana", ana],
          ["from the Lead", Actor.cases.AgentSession.make({ sessionId: LEAD })],
          ["from the owner", OWNER],
        ]);

        yield* orchestrate(pause);

        if (resumed) {
          yield* dispatch(Command.cases.Interrupt.make({ sessionId: S }));
          yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
          yield* dispatch(Command.cases.ResumeQueue.make({ sessionId: S }));
        } else yield* endTurn(driver);

        yield* waitUntil(() => prompts(driver).length === 2);
        expect(prompts(driver)).toEqual(["first", "from the owner"]);
        expect(yield* queue).toEqual([]);
        expect(yield* cancelled).toEqual([HELD, HELD]);
      }).pipe(Effect.provide(layer))
    );
  }
);

test("a worker of another Host's Constellation follows the pause this Host mirrors", async () => {
  const { driver, layer } = setup();
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* working(driver);
      const running = dispatched(planned(), draft(A, "a1", S));

      let mirror: Constellation = ownedElsewhere(running.graph);

      const store = yield* EventStore;
      registerStartupGraphs(store, () => Effect.sync(() => [mirror]));
      yield* started;
      yield* send("before the pause", { actor: ana });

      mirror = ownedElsewhere(apply(running, pause).graph);
      const refused = yield* Effect.flip(send("during the pause", { actor: ana }));
      expect(refused).toMatchObject({ reason: HELD });

      yield* endTurn(driver);
      yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
      expect(prompts(driver)).toEqual(["first"]);
      expect(yield* cancelled).toEqual([HELD]);
    }).pipe(Effect.provide(layer))
  );
});

/** Notes what each try to hand an Idle parent its pending reports came to. */
const watchReports =
  (attempts: Array<"held" | "delivered">, before: Effect.Effect<void> = Effect.void) =>
  (store: EventStore["Service"]): EventStore["Service"] => ({
    ...store,
    commit: (options) => {
      let idle = false;

      const attempt = store
        .commit({
          ...options,
          decide: (model, protect) => {
            idle = model.sessions.get(PARENT)?.session.state === "idle";

            return options.decide(model, protect);
          },
        })
        .pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              if (!idle || options.commandId !== null || !Predicate.isTagged(result, "Committed"))
                return;

              const reported = result.envelopes.some(
                ({ event }) =>
                  DomainEvent.guards.TurnStarted(event) &&
                  TurnTrigger.guards.SubagentsReported(event.turn.trigger)
              );

              if (reported) attempts.push("delivered");
              else if (result.envelopes.length === 0) attempts.push("held");
            })
          )
        );

      return options.commandId === null ? Effect.andThen(before, attempt) : attempt;
    },
  });

test.each([
  ["this Host", "before"],
  ["another Host", "before"],
  ["another Host", "as"],
])(
  "a background Subagent's report waits for %s's Constellation, paused %s it is delivered, to resume",
  async (owner, when) => {
    const driver = makeFakeDriver("codex");
    const childDriver = makeFakeDriver("antigravity");
    const attempts: Array<"held" | "delivered"> = [];
    let asDelivered = Effect.void;
    await Effect.runPromise(
      Effect.gen(function* () {
        const parent = yield* startParent(driver);
        const child = childEvents(parent.session, parent.turns[0]!, "neon", true);
        yield* launchChild(child, childDriver);
        const store = yield* EventStore;
        const running = dispatched(planned(), draft(A, "a1", PARENT));
        const versions = yield* SubscriptionRef.make(0);
        let record = running;
        let mirror: Constellation = ownedElsewhere(running.graph);

        const mirrored = (command: ConstellationCommand) =>
          Effect.suspend(() => {
            record = apply(record, command);
            mirror = ownedElsewhere(record.graph);

            return SubscriptionRef.update(versions, (n) => n + 1);
          });

        const set = owner === "this Host" ? orchestrate : mirrored;

        if (owner === "this Host") yield* assign(PARENT);
        else {
          registerStartupGraphs(
            store,
            () => Effect.sync(() => [mirror]),
            () => Effect.succeed(versions)
          );
          yield* started;
        }

        if (when === "before") yield* set(pause);
        yield* respond(childDriver, child, [assistant("Final finding")]);
        yield* finish(childDriver, child.id, child.turn.id);
        yield* waitFor((m) => m.sessions.get(child.id)?.turns[0]?.status === "completed");

        // The owner's pause is mirrored once the delivery has begun, right before its commit.
        if (when === "as")
          asDelivered = Effect.flatMap(store.model, (m) => {
            if (m.sessions.get(PARENT)?.session.state !== "idle") return Effect.void;
            asDelivered = Effect.void;

            return mirrored(pause);
          });
        yield* finish(driver, PARENT, parent.turns[0]!.id);
        yield* waitFor((m) => m.sessions.get(PARENT)?.session.state === "idle");

        yield* waitUntil(() => attempts.length > 0);
        expect(attempts).not.toContain("delivered");
        expect(yield* store.subagentReports.pending(PARENT)).toHaveLength(1);

        yield* set(resume);
        yield* waitUntil(() => driver.latest(PARENT)?.turns.length === 2);
        expect(driver.latest(PARENT)!.turns[1]!.prompt).toContain("Final finding");
      }).pipe(
        Effect.provide(
          testLayerFor(makeFakes)(
            [driver, childDriver],
            undefined,
            watchReports(
              attempts,
              Effect.suspend(() => asDelivered)
            )
          )
        )
      )
    );
  }
);
