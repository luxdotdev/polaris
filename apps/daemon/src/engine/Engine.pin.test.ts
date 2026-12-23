import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Command, DomainEvent, SessionId, SessionPlacement } from "@polaris/protocol";
import { Clock, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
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

type Env = Engine | EventStore;

const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env>) =>
  Effect.runPromise(program.pipe(Effect.provide(layer)));

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const s = SessionId.make("s-pin");

const pin = (pinned: boolean) => dispatch(Command.cases.PinSession.make({ sessionId: s, pinned }));

describe("pins and origin", () => {
  test("a pin is a Daemon event that survives a restart; asking twice commits once", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const filename = join(tempDir(), "state.sqlite");

          const clock = yield* TestClock.make({ warningDelay: "1 minute" });
          const firstAt = "2026-01-10T00:00:00.000Z";
          const againAt = "2026-01-11T00:00:00.000Z";
          yield* clock.setTime(Date.parse(firstAt));

          const layer = () =>
            engineLayer({ filename, fakes: makeFakes(), drivers: [makeFakeDriver("claude")] }).pipe(
              Layer.provide(Layer.succeed(Clock.Clock)(clock))
            );

          yield* Effect.gen(function* () {
            yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
            const model = yield* waitFor((m) => m.workspaces.size > 0);
            const workspace = [...model.workspaces.values()][0]!;

            yield* dispatch(
              Command.cases.StartSession.make({
                sessionId: s,
                workspaceId: workspace.id,
                harness: "claude",
                placement: SessionPlacement.cases.InPlace.make({}),
                permissionMode: "supervised",
                model: null,
                effort: null,
                prompt: "Walk through the change",
                attachments: [],
                origin: "walkthrough",
              })
            );
            yield* waitFor((m) => m.sessions.has(s));

            const store = yield* EventStore;
            yield* pin(true);
            expect((yield* store.model).sessions.get(s)?.session.pinnedAt).toBe(firstAt);

            yield* clock.setTime(Date.parse(againAt));
            expect((yield* pin(true)).sequence).toBeNull();
            expect((yield* store.model).sessions.get(s)?.session.pinnedAt).toBe(firstAt);

            yield* pin(false);
            expect((yield* store.model).sessions.get(s)?.session.pinnedAt).toBeNull();
            yield* pin(true);
            const modelAfter = yield* store.model;
            expect(modelAfter.sessions.get(s)?.session.pinnedAt).toBe(againAt);

            const log = yield* store.readEvents({
              after: 0,
              upTo: modelAfter.sequence,
              sessionId: s,
            });

            expect(
              log
                .map(({ event }) => event)
                .filter(DomainEvent.guards.SessionPinned)
                .map(({ pinnedAt }) => pinnedAt)
            ).toEqual([firstAt, null, againAt]);
          }).pipe(Effect.provide(layer()));

          yield* Effect.gen(function* () {
            const model = yield* Effect.flatMap(EventStore, (store) => store.model);
            const session = model.sessions.get(s)!.session;

            expect(session.origin).toBe("walkthrough");
            expect(session.pinnedAt).toBe(againAt);
          }).pipe(Effect.provide(layer()));
        })
      )
    ));

  test("pinning an unknown session is refused", async () => {
    const layer = engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      fakes: makeFakes(),
      drivers: [makeFakeDriver("claude")],
    });

    const outcome = await run(layer, Effect.result(pin(true)));

    expect(outcome._tag).toBe("Failure");
  });
});
