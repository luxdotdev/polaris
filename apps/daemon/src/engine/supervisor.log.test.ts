/** A failed Turn's error in the Daemon's log never shows a live secret (ENG-1747, ADR 0089). */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { Command, SessionId, SessionPlacement } from "@polaris/protocol";
import { Effect, Layer, Logger } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { registerLiveRedaction } from "../secrets/liveRedaction.ts";
import { sessionRedaction } from "../secrets/sessionRedaction.ts";
import { ServiceError } from "../services.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const VALUE = "tskey-auth-k3y-never-logged";

const S = SessionId.make("secret-failure-log");

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "test" })
  );

test("a Turn end that can't be recorded is logged without the live secret it quotes", async () => {
  const driver = makeFakeDriver("codex");
  const logged = Promise.withResolvers<string>();
  let refusing = false;

  const logger = Logger.make((entry) => {
    const line = Logger.formatSimple.log(entry);

    if (line.includes("handling TurnEnded")) logged.resolve(line);
  });

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [driver],
    wrapStore: (store) => ({
      ...store,
      commit: (options) =>
        refusing
          ? Effect.fail(
              new ServiceError({ service: "store", message: `can't record "bad key ${VALUE}"` })
            )
          : store.commit(options),
    }),
  }).pipe(Layer.provideMerge(Logger.layer([logger])));

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* registerLiveRedaction(() => sessionRedaction([VALUE]));
        yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
        const model = yield* waitFor((m) => m.workspaces.size > 0);
        yield* dispatch(
          Command.cases.StartSession.make({
            sessionId: S,
            workspaceId: [...model.workspaces.values()][0]!.id,
            harness: "codex",
            placement: SessionPlacement.cases.InPlace.make({}),
            permissionMode: "supervised",
            model: null,
            effort: null,
            prompt: "go",
            attachments: [],
          })
        );
        yield* waitUntil(() => driver.latest(S)?.turns.length === 1);
        const harness = driver.latest(S)!;
        refusing = true;
        harness.emit(
          HarnessEvent.TurnEnded({
            turnId: harness.turns[0]!.turnId,
            status: "failed",
            error: `bad key ${VALUE}`,
          })
        );
        const line = yield* Effect.promise(() => logged.promise);
        refusing = false;

        expect(line).toContain("bad key [secret]");
        expect(line).not.toContain(VALUE);
      })
    ).pipe(Effect.provide(layer))
  );
});
