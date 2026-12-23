import { expect, test } from "bun:test";
import {
  BackgroundTask,
  Command,
  DomainEvent,
  HostStreamItem,
  type Subagent,
  type SessionId,
  SessionStreamItem,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, Option, Predicate, Stream } from "effect";
import { Engine } from "../../engine/Engine.ts";
import { waitFor, waitUntil } from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { call, dispatch, parent, setup, started, task, text } from "./subagents.testing.ts";

const parentRow = Effect.gen(function* () {
  const engine = yield* Engine;

  const snapshot = Option.getOrThrow(
    yield* engine
      .subscribeSession({
        sessionId: parent,
        afterSequence: null,
        turnLimit: null,
        capabilities: ["session.polaris-subagents", "session.child-stop"],
      })
      .pipe(Stream.runHead)
  );

  if (!SessionStreamItem.guards.Snapshot(snapshot)) throw new Error("Missing parent snapshot");

  return snapshot.turns[0]?.subagents[0]?.subagent;
});

for (const surface of ["control", "projection", "foreground"] as const) {
  test(`permission tightening exposes the unconfirmed native stop through ${surface}`, () => {
    const { start, composition } = setup({ mode: "full-access", sharedAntigravity: true });

    return Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { client, antigravity, fx } = yield* start;
          const args = { start: [task], background: surface !== "foreground", requestId: "spawn" };
          const result = yield* call(client, args).pipe(Effect.forkScoped);
          yield* antigravity.awaitTurn(() => antigravity.sessions[0]?.turns.length === 1);
          const harness = antigravity.sessions[0]!;
          const { sessionId } = harness.options;

          if (surface !== "foreground") {
            const reply = yield* Fiber.join(result);
            expect(reply.isError).toBe(false);
            expect(started(reply.structuredContent).started).toEqual([{ name: "neon", sessionId }]);
          }

          harness.emit(
            HarnessEvent.BackgroundTasksChanged({
              tasks: [
                new BackgroundTask({
                  id: "terminal",
                  kind: "command",
                  description: "Watch files",
                }),
              ],
            })
          );
          yield* waitFor((m) => m.sessions.get(sessionId)?.session.backgroundTasks.length === 1);

          const accepted = {
            send: { to: "neon", message: "Review the changes" },
            requestId: "queued",
          };

          if (surface === "control")
            expect(text(yield* call(client, accepted))).toContain("Queued");
          yield* dispatch(
            Command.cases.SetPermissionMode.make({
              sessionId: surface === "control" ? sessionId : parent,
              permissionMode: "supervised",
            })
          );
          yield* waitFor((m) => {
            const record = m.sessions.get(sessionId);

            return (
              record?.turns.at(-1)?.status === "interrupted" &&
              record.session.subagent?.stopPending === true
            );
          });

          yield* waitUntil(() => harness.modes.includes("supervised"));
          const stop = { stop: { to: "neon" } };

          if (surface === "projection") {
            expect(yield* parentRow).toMatchObject({
              status: "working",
              endedAt: null,
              source: { stopPending: true },
            });
          } else if (surface === "control") {
            const retry = yield* call(client, accepted);
            expect(text(retry)).toContain("already accepted");
            expect(text(retry)).toMatch(/not confirmed.*prior work stopped/i);
            expect(text(yield* call(client, args))).toMatch(/not confirmed.*prior work stopped/i);

            for (const control of [stop, { send: { to: "neon", message: "Next task" } }]) {
              const blocked = yield* call(client, control);
              expect(blocked.isError).toBe(true);
              expect(text(blocked)).toMatch(/not confirmed.*prior work stopped/i);
              expect(text(blocked)).toMatch(/Fix:.*user.*Stop/i);
            }
          } else {
            const incomplete = text(yield* Fiber.join(result));
            expect(incomplete).toMatch(/not confirmed.*prior work stopped/i);
            expect(incomplete).not.toMatch(/Finished: neon|neon stopped:/);
            const lead = fx.latest(parent)!;
            lead.emit(
              HarnessEvent.TurnEnded({
                turnId: lead.turns[0]!.turnId,
                status: "completed",
                error: null,
              })
            );
            yield* fx.awaitTurn(() => lead.turns.length === 2);
            expect(lead.turns[1]!.prompt).toMatch(/not confirmed.*prior work stopped/i);
            expect(lead.turns[1]!.prompt).not.toContain("neon stopped:");
          }

          harness.emit(HarnessEvent.BackgroundTasksChanged({ tasks: [] }));
          yield* waitFor((m) => m.sessions.get(sessionId)?.session.subagent?.stopPending === false);
          const settled = yield* parentRow;
          expect(settled).toMatchObject({ status: "interrupted" });
          expect(settled?.source).not.toMatchObject({ stopPending: true });
          expect(text(yield* call(client, stop))).toContain("isn't running");
        })
      ).pipe(Effect.provide(composition))
    );
  });
}

const watchStop = Effect.fnUntraced(function* <E>(
  stream: Stream.Stream<HostStreamItem | SessionStreamItem, E>,
  childId: SessionId
) {
  const ready = yield* Deferred.make<void>();
  const stopped = yield* Deferred.make<Subagent>();
  yield* stream.pipe(
    Stream.runForEach((item) => {
      if (Predicate.isTagged(item, "Synchronized")) return Deferred.succeed(ready, undefined);

      if (
        !Predicate.isTagged(item, "Event") ||
        !DomainEvent.guards.SubagentStarted(item.envelope.event)
      )
        return Effect.void;
      const { subagent } = item.envelope.event;
      const source = subagent.source;

      return subagent.sessionId === parent &&
        source !== undefined &&
        Predicate.isTagged(source, "Polaris") &&
        source.sessionId === childId &&
        source.stopPending === true
        ? Deferred.succeed(stopped, subagent)
        : Effect.void;
    }),
    Effect.forkScoped
  );
  yield* Deferred.await(ready);

  return Deferred.await(stopped);
});

// Older nested-roster Clients know SubagentStarted/Ended but not the raw child-stop event.
test("a tightening after Turn end reaches both live parent rosters as an unconfirmed stop", () => {
  const { composition, start } = setup({ mode: "full-access", sharedAntigravity: true });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;
        yield* call(client, { start: [task] });
        yield* antigravity.awaitTurn(() => antigravity.sessions[0]?.turns.length === 1);
        const harness = antigravity.sessions[0]!;
        const { sessionId } = harness.options;
        harness.emit(
          HarnessEvent.BackgroundTasksChanged({
            tasks: [new BackgroundTask({ id: "cmd", kind: "command", description: "Watch" })],
          }),
          HarnessEvent.TurnEnded({
            turnId: harness.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "idle");
        const capabilities = ["session.subagents", "session.polaris-subagents"] as const;
        const engine = yield* Engine;

        const host = yield* watchStop(
          engine.subscribeHost(null, { capabilities, subagents: true }),
          sessionId
        );

        const session = yield* watchStop(
          engine.subscribeSession({
            sessionId: parent,
            afterSequence: null,
            turnLimit: 1,
            capabilities,
            subagents: true,
          }),
          sessionId
        );

        yield* dispatch(
          Command.cases.SetPermissionMode.make({ sessionId: parent, permissionMode: "supervised" })
        );

        for (const row of [yield* host, yield* session]) {
          expect(row).toMatchObject({
            status: "working",
            endedAt: null,
            source: { sessionId, stopPending: true },
          });
        }
      })
    ).pipe(Effect.provide(composition))
  );
});
