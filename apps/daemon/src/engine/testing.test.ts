import { expect, test } from "bun:test";
import { join } from "node:path";
import { DomainEvent, Workspace, WorkspaceId } from "@polaris/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { EventStore } from "../store/EventStore.ts";
import { cid, tempDir, waitFor, waitUntil } from "./testing.ts";

const workspace = new Workspace({
  id: WorkspaceId.make("wait-regression"),
  path: "/repo",
  name: "repo",
  isGitRepo: true,
  worktreeRoot: "/repo.worktrees",
  hidden: false,
  registeredAt: "2026-12-22T00:00:00.000Z",
});

const sqlite = () => EventStore.layerSqlite(join(tempDir(), "state.sqlite"));

test("waitFor sees a commit during its first snapshot with the TestClock stopped", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      let first = true;

      const racing = EventStore.of({
        ...store,
        model: Effect.gen(function* () {
          const snapshot = yield* store.model;

          if (!first) return snapshot;
          first = false;
          expect(yield* store.subscriberCount).toBe(1);
          yield* store
            .commit({
              commandId: cid(),
              decide: () =>
                Effect.succeed([DomainEvent.cases.WorkspaceRegistered.make({ workspace })]),
            })
            .pipe(Effect.orDie);

          return snapshot;
        }),
      });

      const current = yield* waitFor((model) => model.workspaces.has(workspace.id)).pipe(
        Effect.provideService(EventStore, racing)
      );

      expect(current.workspaces.get(workspace.id)?.name).toBe("repo");
      expect(yield* store.subscriberCount).toBe(0);
    }).pipe(Effect.provide(sqlite()), Effect.provide(TestClock.layer()))
  );
});

test("the named waitFor guard runs on live time and closes its subscriber", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;

      const failure = yield* waitFor(
        (model) => model.workspaces.has(workspace.id),
        20,
        "registered workspace"
      ).pipe(Effect.sandbox, Effect.flip);

      expect(String(failure)).toContain("waitFor timed out after 20 ms: registered workspace");
      expect(yield* store.subscriberCount).toBe(0);
    }).pipe(Effect.provide(sqlite()), Effect.provide(TestClock.layer()))
  );
});

test("the named waitUntil guard runs on live time with the TestClock stopped", async () => {
  const failure = await Effect.runPromise(
    waitUntil(() => false, 20, "Harness received the Turn").pipe(
      Effect.sandbox,
      Effect.flip,
      Effect.provide(TestClock.layer())
    )
  );

  expect(String(failure)).toContain("waitUntil timed out after 20 ms: Harness received the Turn");
});
