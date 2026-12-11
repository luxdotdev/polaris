import { expect, test } from "bun:test";
import {
  BackgroundTask,
  Command,
  DomainEvent,
  type HostStreamItem,
  SessionStreamItem,
} from "@polaris/protocol";
import { Effect, Fiber, Option, Predicate, Stream } from "effect";
import { Engine } from "../../engine/Engine.ts";
import { waitFor, waitUntil } from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { call, dispatch, parent, setup, task, text } from "./subagents.testing.ts";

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
          yield* waitUntil(() => antigravity.sessions[0]?.turns.length === 1);
          const harness = antigravity.sessions[0]!;
          const { sessionId } = harness.options;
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
          yield* waitFor((m) => m.sessions.get(sessionId)?.turns.at(-1)?.status === "interrupted");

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
            yield* waitUntil(() => lead.turns.length === 2);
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

// Older nested-roster Clients know SubagentStarted/Ended but not the raw child-stop event.
test("a tightening after Turn end reaches both live parent rosters as an unconfirmed stop", () => {
  const { composition, start } = setup({ mode: "full-access", sharedAntigravity: true });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;
        yield* call(client, { start: [task] });
        yield* waitUntil(() => antigravity.sessions[0]?.turns.length === 1);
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
        const host: HostStreamItem[] = [];
        const session: SessionStreamItem[] = [];
        yield* engine.subscribeHost(null, { capabilities, subagents: true }).pipe(
          Stream.runForEach((i) => Effect.sync(() => void host.push(i))),
          Effect.forkScoped
        );
        yield* engine
          .subscribeSession({
            sessionId: parent,
            afterSequence: null,
            turnLimit: 1,
            capabilities,
            subagents: true,
          })
          .pipe(
            Stream.runForEach((i) => Effect.sync(() => void session.push(i))),
            Effect.forkScoped
          );
        yield* waitUntil(() =>
          [host, session].every((items) => items.some(Predicate.isTagged("Synchronized")))
        );
        yield* dispatch(
          Command.cases.SetPermissionMode.make({ sessionId: parent, permissionMode: "supervised" })
        );
        yield* waitUntil(() => harness.modes.includes("supervised"));

        for (const items of [host, session]) {
          const row = items.find(
            (i) =>
              Predicate.isTagged(i, "Event") && DomainEvent.guards.SubagentStarted(i.envelope.event)
          );

          expect(row).toMatchObject({
            envelope: { event: { subagent: { status: "working", source: { stopPending: true } } } },
          });
        }
      })
    ).pipe(Effect.provide(composition))
  );
});
