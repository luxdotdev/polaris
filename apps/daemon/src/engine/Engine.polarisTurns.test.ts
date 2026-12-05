/** Turns Polaris starts for a Constellation (ADR 0122) are not the Harness's own Turns. */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  Command,
  ConstellationId,
  DomainEvent,
  PersonId,
  SessionId,
  SessionPlacement,
  Share,
  ShareId,
  SharePerson,
  ShareTarget,
  Turn,
  TurnId,
  TurnTrigger,
} from "@polaris/protocol";
import { Effect, Layer, Predicate } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { ShareBook } from "../shares/identities.ts";
import { EventStore } from "../store/EventStore.ts";
import { queueOf } from "../store/queuedTurns.ts";
import { Engine } from "./Engine.ts";
import { stateChanged } from "./session.events.ts";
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

const S = SessionId.make("s-polaris-turns");

const POLARIS = TurnId.make("polaris-started");

const C = ConstellationId.make("c1");

const ANA = new Share({
  id: ShareId.make("share-ana"),
  target: ShareTarget.cases.Session.make({ sessionId: S }),
  issuer: "https://accounts.example",
  person: new SharePerson({
    id: PersonId.make("person-ana"),
    login: "ana",
    name: "Ana",
    avatarUrl: null,
    commitEmail: null,
  }),
  role: "contributor",
  grant: ["read", "comment", "approve", "turn"],
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2999-01-01T00:00:00.000Z",
  revokedAt: null,
});

const TRIGGERS = [
  [
    "a Watch Turn",
    TurnTrigger.cases.WatchTurn.make({
      constellationId: C,
      leadTurnIds: [TurnId.make("lead-1")],
      sinceRevision: 3,
    }),
  ],
  ["a Constellation digest", TurnTrigger.cases.ConstellationDigest.make({ constellationId: C })],
] as const;

const layerWith = (driver: FakeDriver, shares: ReadonlyArray<Share>) =>
  engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [driver],
  }).pipe(Layer.provide(Layer.succeed(ShareBook)({ all: Effect.succeed(shares), bind: () => {} })));

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid("polaris-turns"), command, deviceLabel: "MacBook" })
  );

const send = (prompt: string) =>
  dispatch(Command.cases.SendTurn.make({ sessionId: S, prompt, attachments: [] }));

const end = (driver: FakeDriver, turnId: TurnId) =>
  Effect.sync(() =>
    driver.latest(S)!.emit(HarnessEvent.TurnEnded({ turnId, status: "completed", error: null }))
  );

/** An Idle session after one user Turn, then a Turn Polaris started with `trigger`, in flight. */
const polarisTurnWorking = (driver: FakeDriver, trigger: TurnTrigger) =>
  Effect.gen(function* () {
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
    const registered = yield* waitFor((m) => m.workspaces.size > 0);
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId: S,
        workspaceId: [...registered.workspaces.keys()][0]!,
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
    yield* end(driver, driver.latest(S)!.turns[0]!.turnId);
    const idle = yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
    const { session } = idle.sessions.get(S)!;
    const store = yield* EventStore;

    yield* store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.TurnStarted.make({
            turn: new Turn({
              id: POLARIS,
              sessionId: S,
              index: session.turnCount,
              prompt: "What changed in the Constellation",
              trigger,
              attachments: [],
              model: session.model,
              effort: session.effort,
              status: "working",
              checkpointBefore: null,
              checkpointAfter: null,
              startedAt: "2026-12-05T00:00:00.000Z",
              endedAt: null,
            }),
          }),
          stateChanged(S, "working"),
        ]),
    });
  });

describe.each(TRIGGERS)("a Turn sent while %s is in flight", (_, trigger) => {
  test("queues in a shared session and runs after it as the user's own Turn", async () => {
    const driver = makeFakeDriver("claude");

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* polarisTurnWorking(driver, trigger);
        yield* send("mine");

        const store = yield* EventStore;
        const waiting = (yield* store.model).sessions.get(S)!;

        expect(queueOf(waiting).map((q) => q.prompt)).toEqual(["mine"]);
        // Nothing reached the Harness: the prompt was not steered into Polaris's Turn.
        expect(driver.latest(S)!.turns.map((t) => t.prompt)).toEqual(["first"]);

        yield* end(driver, POLARIS);
        yield* waitUntil(() => driver.latest(S)!.turns.length === 2);
        const mine = driver.latest(S)!.turns[1]!;

        expect(mine.prompt).toBe("mine");
        expect(mine.turnId).not.toBe(POLARIS);
        yield* end(driver, mine.turnId);
        const done = yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");

        // Polaris's Turn and the user's each count as a user Turn; neither folds into another.
        expect(
          done.sessions.get(S)!.turns.map((t) => [t.prompt, t.userTurnNumber, t.status])
        ).toEqual([
          ["first", 1, "completed"],
          ["What changed in the Constellation", 2, "completed"],
          ["mine", 3, "completed"],
        ]);
      }).pipe(Effect.provide(layerWith(driver, [ANA])))
    );
  });

  test("is refused in a session nobody shares, like any Turn in flight", async () => {
    const driver = makeFakeDriver("claude");

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* polarisTurnWorking(driver, trigger);

        const reason = yield* Effect.flip(send("mine")).pipe(
          Effect.map((error) =>
            Predicate.isTagged(error, "CommandRejected") ? error.reason : error._tag
          )
        );

        expect(reason).toBe("the session is working; wait for the Turn to end");
        expect(driver.latest(S)!.turns.map((t) => t.prompt)).toEqual(["first"]);
      }).pipe(Effect.provide(layerWith(driver, [])))
    );
  });
});
