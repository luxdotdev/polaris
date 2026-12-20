import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Command,
  DomainEvent,
  DAYBREAK_UNAVAILABLE_ON_MODEL,
  Model,
  SessionId,
  SessionPlacement,
} from "@polaris/protocol";
import { Effect } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { patchSession, patchTurn } from "../store/model.ts";
import { newSession, newTurn, SESSION } from "./session.testing.ts";
import { Engine } from "./Engine.ts";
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

const sol = "gpt-6-sol";

const listModels = Effect.succeed([
  new Model({
    id: sol,
    name: sol,
    description: null,
    efforts: [],
    defaultEffort: null,
    isDefault: true,
    daybreak: "available",
  }),
]);

test("Daybreak survives a Turn and same-Model Fork, and a refused switch leaves the pick alone", async () => {
  const codex = makeFakeDriver("codex", { onTurn: completesTurns() });

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [{ ...codex, driver: { ...codex.driver, listModels } }, makeFakeDriver("claude")],
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;

      const dispatch = (command: Command) =>
        engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" });

      const path = fakeRepo();
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path, name: null }));
      const workspaceId = [...(yield* store.model).workspaces.values()][0]!.id;
      const sessionId = SessionId.make("blue");

      const start = (harness: string, model: string, daybreak: boolean) =>
        dispatch(
          Command.cases.StartSession.make({
            sessionId,
            workspaceId,
            harness,
            placement: SessionPlacement.cases.InPlace.make({}),
            permissionMode: "supervised",
            model,
            daybreak,
            effort: null,
            prompt: "hello",
            attachments: [],
          })
        );

      expect(yield* Effect.flip(start("claude", sol, true))).toMatchObject({
        reason: "Daybreak is only available for Codex",
      });
      expect(yield* Effect.flip(start("codex", "daybreak-red", false))).toMatchObject({
        reason: "Polaris doesn't run Daybreak Red. Choose gpt-6-sol with Daybreak on instead.",
      });
      yield* start("codex", "daybreak-blue", false);
      const idle = yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "idle");
      const first = idle.sessions.get(sessionId)!.turns[0]!;
      expect(first).toMatchObject({ model: sol, daybreak: true });
      expect(codex.latest(sessionId)?.options).toMatchObject({ model: sol, daybreak: true });

      for (const [model, expected] of [
        [null, true],
        [sol, true],
        ["gpt-6.3-astra", false],
      ] as const) {
        const child = SessionId.make(`child-${model}`);
        yield* dispatch(
          Command.cases.ForkSession.make({
            sessionId: child,
            fromSessionId: sessionId,
            fromTurnId: first.id,
            harness: "codex",
            model,
            effort: null,
          })
        );
        expect((yield* store.model).sessions.get(child)?.session.daybreak).toBe(expected);
      }

      const set = (model: string, daybreak?: boolean) =>
        dispatch(
          Command.cases.SetModel.make(
            daybreak === undefined
              ? { sessionId, model, effort: null }
              : { sessionId, model, effort: null, daybreak }
          )
        );

      expect(yield* Effect.flip(set("gpt-6.3-astra"))).toMatchObject({
        reason: DAYBREAK_UNAVAILABLE_ON_MODEL,
      });
      expect((yield* set(sol)).sequence).toBeNull();
      yield* set(sol, false);
      yield* dispatch(Command.cases.SendTurn.make({ sessionId, prompt: "again", attachments: [] }));

      const done = yield* waitFor(
        (m) => m.sessions.get(sessionId)?.turns[1]?.status === "completed"
      );

      expect(done.sessions.get(sessionId)?.turns.map((t) => t.daybreak)).toEqual([true, false]);
      expect(codex.latest(sessionId)?.turns.map((t) => t.daybreak)).toEqual([true, false]);
      yield* set(sol, true);
      expect((yield* store.model).sessions.get(sessionId)?.session.daybreak).toBe(true);
    }).pipe(Effect.provide(layer))
  );
});

const red = "gpt-daybreak-red-latest";

const blue = "gpt-daybreak-blue-latest";

const refusedRed = "Polaris doesn't run Daybreak Red. Choose gpt-6-sol with Daybreak on instead.";

test.each([
  [blue, blue, "Daybreak is only available for Codex"],
  [red, red, refusedRed],
  [sol, red, refusedRed],
  [red, sol, refusedRed],
] as const)("fx replay: session %s, interrupted Turn %s", async (model, prior, reason) => {
  const fx = makeFakeDriver("fx");

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [fx],
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;
      const session = patchSession(newSession("fx", "idle"), { model });
      const turn = patchTurn(newTurn("old", 0), { model: prior, status: "interrupted" });
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.SessionCreated.make({ session, starter: session.starter }),
            DomainEvent.cases.TurnStarted.make({ turn }),
          ]),
      });
      const record = () => Effect.map(store.model, (m) => m.sessions.get(SESSION)!);

      expect((yield* record()).session).toMatchObject({ model, daybreak: false });

      const refuse = (command: Command) =>
        Effect.flip(engine.dispatch({ commandId: cid(), command, deviceLabel: "test" }));

      if (model !== sol)
        expect(
          yield* refuse(
            Command.cases.SendTurn.make({ sessionId: SESSION, prompt: "next", attachments: [] })
          )
        ).toMatchObject({ reason });
      expect(yield* refuse(Command.cases.Continue.make({ sessionId: SESSION }))).toMatchObject({
        reason,
      });
      expect((yield* record()).turns).toMatchObject([{ model: prior, status: "interrupted" }]);
      expect(fx.latest(SESSION)).toBeUndefined();
    }).pipe(Effect.provide(layer))
  );
});
