import { expect, test } from "bun:test";
import { join } from "node:path";
import { CommandId, DomainEvent, type SessionState } from "@polaris/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "./EventStore.ts";
import { session, SID, workspace } from "./worktreeFence.testing.ts";

const inTree = (body: (tree: string) => Effect.Effect<void, unknown, EventStore>) =>
  Effect.gen(function* () {
    const dir = newTempDir("worktree-fence-");
    yield* body(join(dir, "tree")).pipe(Effect.ensuring(Effect.sync(() => removeTempDir(dir))));
  }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")), Effect.runPromise);

const seed = (tree: string) =>
  Effect.flatMap(EventStore, (store) =>
    store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({ workspace }),
          DomainEvent.cases.SessionCreated.make({ session: session(SID, join(tree, "app")) }),
        ]),
    })
  );

const entering = (state: SessionState) =>
  DomainEvent.cases.SessionStateChanged.make({ sessionId: SID, state, reason: null });

const stateNow = Effect.flatMap(EventStore, (store) =>
  Effect.map(store.model, (model) => model.sessions.get(SID)?.session.state)
);

test("a start in a worktree being removed waits, then is decided afresh under its own receipt", () =>
  inTree((tree) =>
    Effect.gen(function* () {
      const store = yield* EventStore;
      yield* seed(tree);
      const release = yield* Deferred.make<void>();
      const raised = yield* Deferred.make<void>();
      const seen: Array<string | undefined> = [];
      const commandId = CommandId.make("start");

      const removal = yield* Effect.forkChild(
        store.whileRemoving(
          tree,
          Effect.andThen(Deferred.succeed(raised, undefined), Deferred.await(release))
        )
      );

      yield* Deferred.await(raised);

      const start = yield* Effect.forkChild(
        store.commit({
          commandId,
          alsoReceipt: CommandId.make("start:alias"),
          decide: (model) => {
            seen.push(model.sessions.get(SID)?.session.title);

            return Effect.succeed([entering("starting")]);
          },
        })
      );

      // Other work commits meanwhile, also in the same session, and doesn't wait behind the start.
      while (seen.length === 0) yield* Effect.yieldNow;
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([DomainEvent.cases.SessionRenamed.make({ sessionId: SID, title: "new" })]),
      });
      expect(yield* stateNow).toBe("idle");
      expect(yield* store.hasCommandReceipt(commandId, "any")).toBe(false);
      expect(yield* store.hasCommandReceipt(CommandId.make("start:alias"), "any")).toBe(false);

      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(removal);
      expect((yield* Fiber.join(start))._tag).toBe("Committed");
      expect(seen).toEqual(["one", "new"]);
      expect(yield* stateNow).toBe("starting");
      expect(yield* store.hasCommandReceipt(commandId)).toBe(true);
    })
  ));

test("a failed removal lowers the fence", () =>
  inTree((tree) =>
    Effect.gen(function* () {
      const store = yield* EventStore;
      yield* seed(tree);
      yield* Effect.flip(store.whileRemoving(tree, Effect.fail("git refused")));
      yield* store.commit({
        commandId: null,
        decide: () => Effect.succeed([entering("starting")]),
      });
      expect(yield* stateNow).toBe("starting");
    })
  ));
