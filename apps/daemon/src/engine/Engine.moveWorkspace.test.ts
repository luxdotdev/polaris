import { expect, test } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command, NotFound, orderWorkspaces, WorkspaceId } from "@polaris/protocol";
import { Effect } from "effect";
import { removeTempDir } from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import { cid, engineLayer, makeFakeDriver, makeFakes } from "./testing.ts";

test("MoveWorkspace orders a Host's Workspaces, and the order outlives edits and a restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "polaris-order-"));

  const layer = () =>
    engineLayer({
      filename: join(root, "state.sqlite"),
      fakes: makeFakes(),
      drivers: [makeFakeDriver("codex")],
    });

  const listed = Effect.gen(function* () {
    const store = yield* EventStore;

    return orderWorkspaces((yield* store.model).workspaces.values());
  });

  const names = Effect.map(listed, (list) => list.map((w) => w.name));

  const dispatch = (command: Command) =>
    Effect.flatMap(Engine, (engine) =>
      engine.dispatch({ commandId: cid(), deviceLabel: "test", command })
    );

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        for (const name of ["a", "b", "c"]) {
          const path = join(root, name);
          yield* Effect.promise(() => mkdir(path));
          yield* dispatch(Command.cases.RegisterWorkspace.make({ path, name }));
        }

        const [a, b, c] = yield* listed;

        if (a === undefined || b === undefined || c === undefined)
          throw new Error("not registered");

        yield* dispatch(Command.cases.MoveWorkspace.make({ workspaceId: c.id, before: a.id }));
        expect(yield* names).toEqual(["c", "a", "b"]);

        // Hidden and set up later: each edit rewrites the Workspace and must keep its place.
        yield* dispatch(Command.cases.SetWorkspaceHidden.make({ workspaceId: c.id, hidden: true }));
        yield* dispatch(Command.cases.SetWorktreeSetup.make({ workspaceId: a.id, setup: null }));
        expect(yield* names).toEqual(["c", "a", "b"]);

        const gone = yield* Effect.flip(
          dispatch(
            Command.cases.MoveWorkspace.make({
              workspaceId: b.id,
              before: WorkspaceId.make("gone"),
            })
          )
        );

        expect(gone).toEqual(new NotFound({ what: "workspace", id: "gone" }));
      }).pipe(Effect.scoped, Effect.provide(layer()))
    );

    const reopened = await Effect.runPromise(names.pipe(Effect.scoped, Effect.provide(layer())));

    expect(reopened).toEqual(["c", "a", "b"]);
  } finally {
    removeTempDir(root);
  }
});
