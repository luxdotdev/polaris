/** `BackgroundCommand`: refused unless the Turn in flight runs the command; then the live Harness moves it. */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Command,
  DomainEvent,
  SessionId,
  SessionPlacement,
  type TurnId,
  TurnItem,
} from "@polaris/protocol";
import {
  Deferred,
  Effect,
  Exit,
  Option,
  Predicate,
  Queue,
  Result,
  type Scope,
  Stream,
} from "effect";
import { HarnessError, HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  type FakeDriver,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "./testing.ts";

const sessionId = SessionId.make("s-background");

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const background = (itemId: string | null) =>
  Effect.exit(dispatch(Command.cases.BackgroundCommand.make({ sessionId, itemId })));

const refusal = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? JSON.stringify(exit) : "accepted";

const command = (id: string, status: "running" | "completed") =>
  TurnItem.cases.CommandExecution.make({
    id,
    command: "bun dev",
    cwd: "/repo",
    output: "",
    exitCode: null,
    status,
  });

/** A Claude session whose Turn is working, with `bun dev` (item c1) running in it. */
const withRunningCommand = <A, E>(
  claude: FakeDriver,
  handedOff: Deferred.Deferred<TurnId>,
  body: (
    emit: (...events: ReadonlyArray<HarnessEvent>) => void,
    turnId: TurnId
  ) => Effect.Effect<A, E, Engine | EventStore | Scope.Scope>
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const repo = fakeRepo();
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
      const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));
      const workspace = [...model.workspaces.values()].find((w) => w.path === repo)!;

      yield* dispatch(
        Command.cases.StartSession.make({
          sessionId,
          workspaceId: workspace.id,
          harness: "claude",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "start the dev server",
          attachments: [],
        })
      );
      yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");
      const turnId = yield* Deferred.await(handedOff);
      const harness = claude.latest(sessionId)!;
      const emit = (...events: ReadonlyArray<HarnessEvent>) => harness.emit(...events);
      const before = yield* background(null);
      const store = yield* EventStore;
      const commits = yield* store.subscribe({ sessionId });

      // c0's completion lands after c1's progress, so it fences that progress in the Harness feed.
      emit(
        HarnessEvent.ItemUpdated({ turnId, item: command("c1", "running") }),
        HarnessEvent.ItemCompleted({ turnId, item: command("c0", "completed") })
      );

      const marker = yield* commits.pipe(
        Stream.filter(
          (item) =>
            Predicate.isTagged(item, "Event") &&
            DomainEvent.guards.TurnItemCompleted(item.envelope.event) &&
            item.envelope.event.turnId === turnId &&
            item.envelope.event.item.id === "c0"
        ),
        Stream.runHead
      );

      expect(Option.isSome(marker)).toBe(true);
      const inFlight = yield* store.inFlight(sessionId);
      expect(inFlight?.turnId).toBe(turnId);
      const running = inFlight?.items.get("c1");
      expect(TurnItem.guards.CommandExecution(running) && running.status).toBe("running");

      return { before, after: yield* body(emit, turnId) };
    })
  ).pipe(
    Effect.timeout("20 seconds"),
    Effect.provide(
      engineLayer({
        filename: join(tempDir(), "state.sqlite"),
        fakes: makeFakes(),
        drivers: [claude],
      })
    )
  );

const backgroundHarness = (options: Parameters<typeof makeFakeDriver>[1] = {}) => {
  const handedOff = Deferred.makeUnsafe<TurnId>();

  const claude = makeFakeDriver("claude", {
    ...options,
    onTurn: ({ turnId }) => {
      Deferred.doneUnsafe(handedOff, Effect.succeed(turnId));

      return [];
    },
  });

  return { claude, handedOff };
};

test("a running command moves to the background, by id or all at once", async () => {
  const movedAck = Effect.runSync(Queue.unbounded<void>());

  const { claude, handedOff } = backgroundHarness({
    backgroundReply: () => Queue.offer(movedAck, undefined).pipe(Effect.as(true)),
  });

  const result = await Effect.runPromise(
    withRunningCommand(claude, handedOff, (emit, turnId) =>
      Effect.gen(function* () {
        const unknown = yield* background("c9");
        const byId = yield* background("c1");
        yield* Queue.take(movedAck);
        const all = yield* background(null);
        yield* Queue.take(movedAck);
        const moved = claude.latest(sessionId)!.backgrounded;
        emit(HarnessEvent.TurnEnded({ turnId, status: "completed", error: null }));
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "idle");

        return { unknown, byId, all, moved, ended: yield* background(null) };
      })
    )
  );

  expect(refusal(result.before)).toContain("no command is running");
  expect(refusal(result.after.unknown)).toContain("command c9 is not running");
  expect(Exit.isSuccess(result.after.byId) && Exit.isSuccess(result.after.all)).toBe(true);
  expect(result.after.moved).toEqual(["c1", null]);
  expect(refusal(result.after.ended)).toContain("there is no Turn in flight");
}, 30_000);

test("a Harness that can't run commands in the background is refused, and never asked", async () => {
  const { claude, handedOff } = backgroundHarness({ backgroundCommand: false });

  const result = await Effect.runPromise(
    withRunningCommand(claude, handedOff, () => background("c1"))
  );

  expect(refusal(result.after)).toContain("claude cannot run a command in the background");
  expect(claude.latest(sessionId)!.backgrounded).toEqual([]);
}, 30_000);

// ENG-389: the Client hears when the Harness finds nothing to move, or refuses.
test.each<[string, () => Effect.Effect<boolean, HarnessError>, string, string]>([
  [
    "finds nothing to move",
    () => Effect.succeed(false),
    "the command already finished",
    "every command had already finished",
  ],
  [
    "refuses",
    () =>
      Effect.fail(
        new HarnessError({
          harness: "claude",
          message: "Could not move the command to the background",
          cause: new Error("background tasks are disabled"),
        })
      ),
    "background tasks are disabled",
    "background tasks are disabled",
  ],
])(
  "an accepted move the Harness %s is recorded for the Client",
  async (_, reply, byId, all) => {
    const { claude, handedOff } = backgroundHarness({ backgroundReply: reply });

    const result = await Effect.runPromise(
      withRunningCommand(claude, handedOff, () =>
        Effect.gen(function* () {
          const store = yield* EventStore;

          const failMove = (itemId: string | null) =>
            Effect.scoped(
              Effect.gen(function* () {
                const commits = yield* store.subscribe({ sessionId });
                expect(Exit.isSuccess(yield* background(itemId))).toBe(true);

                const found = yield* commits.pipe(
                  Stream.filterMap((item) => {
                    if (!Predicate.isTagged(item, "Event")) return Result.fail(undefined);
                    const { event } = item.envelope;

                    return DomainEvent.guards.SessionBackgroundCommandFailed(event)
                      ? Result.succeed({ itemId: event.itemId, reason: event.reason })
                      : Result.fail(undefined);
                  }),
                  Stream.runHead
                );

                return Option.getOrThrow(found);
              })
            );

          return [yield* failMove("c1"), yield* failMove(null)];
        })
      )
    );

    expect(result.after).toEqual([
      { itemId: "c1", reason: byId },
      { itemId: null, reason: all },
    ]);
  },
  30_000
);
