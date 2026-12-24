import { expect, test } from "bun:test";
import { mkdirSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { Command, SessionId, SessionPlacement, TurnItem } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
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
  waitUntil,
} from "./testing.ts";

const S = SessionId.make("s-directory");

const command = (cwd: string, status: "running" | "completed") =>
  TurnItem.cases.CommandExecution.make({
    id: "c1",
    command: "bun test",
    cwd,
    output: "",
    exitCode: status === "running" ? null : 0,
    status,
  });

test("a command is recorded with the directory it started in, whatever its path becomes (V-87)", async () => {
  const codex = makeFakeDriver("codex");
  const dir = tempDir();
  const elsewhere = join(dir, "elsewhere");
  const worktree = join(dir, "worktree");
  mkdirSync(elsewhere);
  mkdirSync(worktree);

  const recorded = await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;

      const dispatch = (c: Command) =>
        engine.dispatch({ commandId: cid(), command: c, deviceLabel: "MacBook" });

      const repo = fakeRepo();
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
      const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));
      yield* dispatch(
        Command.cases.StartSession.make({
          sessionId: S,
          workspaceId: [...model.workspaces.values()].find((w) => w.path === repo)!.id,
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
      const turnId = harness.turns[0]!.turnId;
      harness.emit(HarnessEvent.ItemUpdated({ turnId, item: command(elsewhere, "running") }));

      while ((yield* store.inFlight(S))?.items.has("c1") !== true) yield* Effect.sleep("2 millis");

      const before = realpathSync.native(elsewhere);
      renameSync(elsewhere, `${elsewhere}-moved`);
      symlinkSync(worktree, elsewhere);
      harness.emit(HarnessEvent.ItemCompleted({ turnId, item: command(elsewhere, "completed") }));

      let item: TurnItem | undefined;

      while (item === undefined) {
        const upTo = (yield* store.model).sequence;
        item = (yield* store.readTurnItems({ turnIds: [turnId], upTo }))
          .get(turnId)
          ?.find((i) => i.id === "c1");
        yield* Effect.sleep("2 millis");
      }

      return { before, item };
    }).pipe(
      Effect.scoped,
      Effect.timeout("20 seconds"),
      Effect.provide(
        engineLayer({ filename: join(dir, "state.sqlite"), fakes: makeFakes(), drivers: [codex] })
      )
    )
  );

  expect(Predicate.isTagged(recorded.item, "CommandExecution") && recorded.item.realCwd).toBe(
    recorded.before
  );
});
