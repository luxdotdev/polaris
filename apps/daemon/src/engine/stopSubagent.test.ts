/** `StopSubagent`: refused where the Harness can't or the Subagent isn't working; else the live Harness stops it. */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Command,
  DomainEvent,
  SessionId,
  SessionPlacement,
  SubagentId,
  type TurnId,
} from "@polaris/protocol";
import { Deferred, Effect, Option, Predicate, Result, Stream } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "./testing.ts";

const sessionId = SessionId.make("s-stop-sub");

const SUB = SubagentId.make("sub-1");

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const stop = (subagentId: SubagentId) =>
  dispatch(Command.cases.StopSubagent.make({ sessionId, subagentId })).pipe(
    Effect.as(null),
    Effect.catchTag("CommandRejected", ({ reason }) => Effect.succeed(reason))
  );

const run = (stopSubagent: boolean) => {
  const delivered = Deferred.makeUnsafe<TurnId>();
  const stopped = Deferred.makeUnsafe<SubagentId>();

  const claude = makeFakeDriver("claude", {
    stopSubagent,
    onTurn: ({ turnId }) => {
      Deferred.doneUnsafe(delivered, Effect.succeed(turnId));

      return [];
    },
  });

  const driver = {
    ...claude,
    driver: {
      ...claude.driver,
      open: (options: Parameters<typeof claude.driver.open>[0]) =>
        claude.driver.open(options).pipe(
          Effect.map((session) => ({
            ...session,
            stopSubagent: (id: SubagentId) =>
              (session.stopSubagent?.(id) ?? Effect.void).pipe(
                Effect.tap(() => Deferred.succeed(stopped, id))
              ),
          }))
        ),
    },
  };

  return Effect.runPromise(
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
          prompt: "explore",
          attachments: [],
        })
      );
      yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");
      const turnId = yield* Deferred.await(delivered);
      const harness = claude.latest(sessionId)!;
      const unknown = yield* stop(SUB);

      harness.emit(
        HarnessEvent.SubagentStarted({
          turnId,
          subagentId: SUB,
          parentItemId: "call-1",
          title: "Find the bug",
          agent: "Explore",
          model: null,
        })
      );
      yield* waitFor((m) => m.sessions.get(sessionId)?.subagents.get(SUB)?.status === "working");
      const working = yield* stop(SUB);

      if (!stopSubagent)
        return { unknown, working, ended: null, stopped: harness.stoppedSubagents };
      expect(yield* Deferred.await(stopped)).toBe(SUB);

      yield* Effect.scoped(
        Effect.gen(function* () {
          const store = yield* EventStore;
          const committed = yield* store.subscribe({ sessionId });
          harness.emit(HarnessEvent.SubagentEnded({ subagentId: SUB, status: "interrupted" }));

          const completion = yield* committed.pipe(
            Stream.filterMap((item) => {
              if (!Predicate.isTagged(item, "Event")) return Result.fail(undefined);
              const { event } = item.envelope;

              return DomainEvent.guards.SubagentEnded(event) &&
                event.subagent.id === SUB &&
                event.subagent.turnId === turnId
                ? Result.succeed(event.subagent)
                : Result.fail(undefined);
            }),
            Stream.runHead
          );

          expect(Option.getOrThrow(completion).status).toBe("interrupted");
          expect((yield* store.model).sessions.get(sessionId)?.subagents.has(SUB)).toBe(false);
        })
      );

      const ended = yield* stop(SUB);

      return { unknown, working, ended, stopped: harness.stoppedSubagents };
    }).pipe(
      Effect.timeout("20 seconds"),
      Effect.provide(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [driver],
        })
      )
    )
  );
};

test("a working Subagent is stopped through its Harness; one not working is refused", async () => {
  const result = await run(true);

  expect(result.unknown).toBe("subagent sub-1 is not working");
  expect(result.working).toBeNull();
  expect(result.stopped).toEqual(["sub-1"]);
  expect(result.ended).toBe("subagent sub-1 is not working");
}, 30_000);

test("a Harness that can't stop one Subagent refuses, saying so", async () => {
  const result = await run(false);

  expect(result.working).toBe("claude cannot stop one subagent");
  expect(result.stopped).toEqual([]);
}, 30_000);
