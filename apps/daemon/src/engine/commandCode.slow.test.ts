/** The Engine records what a worker's command ran on, with real git (ADR 0011). */
import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import {
  AttemptId,
  Command,
  SessionId,
  SessionPlacement,
  type TurnId,
  TurnItem,
} from "@polaris/protocol";
import { Effect } from "effect";
import { git, initRepo } from "../constellation/cleanup/repo.testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import { commandItem, passedItem } from "./commandCode.testing.ts";
import {
  cid,
  engineLayer,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const S = SessionId.make("s-code");

test("a worker's pass is recorded with its checkout and the tree it ran on", async () => {
  const codex = makeFakeDriver("codex");
  const dir = tempDir();
  const { repo } = initRepo(dir);

  const ranOn = await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;
      store.setTurnAttemptSource?.(() => AttemptId.make("a1"));

      const dispatch = (c: Command) =>
        engine.dispatch({ commandId: cid(), command: c, deviceLabel: "MacBook" });

      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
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
          prompt: "test it",
          attachments: [],
        })
      );
      yield* waitUntil(() => codex.latest(S)?.turns.length === 1, undefined, "Turn delivered");
      const harness = codex.latest(S)!;
      const turnId: TurnId = harness.turns[0]!.turnId;

      const recorded = Effect.gen(function* () {
        const upTo = (yield* store.model).sequence;
        const items = (yield* store.readTurnItems({ turnIds: [turnId], upTo })).get(turnId) ?? [];

        return items.find((item) => TurnItem.guards.CommandExecution(item) && item.ranOn);
      });

      // A command that ends before its first tree is read has none, so they run until one has.
      let found = yield* recorded;

      for (let n = 0; found === undefined; n++) {
        const id = `c${n}`;
        harness.emit(HarnessEvent.ItemUpdated({ turnId, item: commandItem(repo, { id }) }));
        yield* Effect.sleep("50 millis");
        harness.emit(HarnessEvent.ItemCompleted({ turnId, item: passedItem(repo, { id }) }));
        yield* Effect.sleep("50 millis");
        found = yield* recorded;
      }

      return TurnItem.guards.CommandExecution(found) ? found.ranOn : undefined;
    }).pipe(
      Effect.scoped,
      Effect.timeout("30 seconds"),
      Effect.provide(
        engineLayer({ filename: `${dir}/state.sqlite`, fakes: makeFakes(), drivers: [codex] })
      )
    )
  );

  expect(ranOn).toEqual({
    root: realpathSync.native(repo),
    tree: git(repo, "rev-parse", "HEAD^{tree}"),
  });
}, 40_000);
