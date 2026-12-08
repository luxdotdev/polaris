import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DomainEvent, Workspace, WorkspaceId } from "@polaris/protocol";
import { Effect, Layer, Stream } from "effect";
import { FileSearchLive } from "../files/FileSearch.ts";
import { FilesRpcs, FilesRpcsLive } from "../files/FilesRpcs.ts";
import { makeFakeBlobChannel } from "../files/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { RpcTest } from "effect/rpc";
import { isDirectoryMissing, refreshWorkspacePresence } from "./presence.ts";

const root = mkdtempSync(join(tmpdir(), "presence-"));

const locked = join(root, "locked");

afterAll(() => {
  chmodSync(locked, 0o755);
  rmSync(root, { recursive: true, force: true });
});

mkdirSync(join(root, "here"));

writeFileSync(join(root, "file"), "");

mkdirSync(join(locked, "inside"), { recursive: true });

chmodSync(locked, 0o000);

describe("isDirectoryMissing", () => {
  test.each([
    ["a directory", join(root, "here"), false],
    ["nothing (ENOENT)", join(root, "gone"), true],
    ["a file", join(root, "file"), true],
    ["a path through a file", join(root, "file", "below"), true],
    ["a directory it may not read (EACCES)", join(locked, "inside"), false],
  ])("%s", async (_, path, missing) => {
    expect(await Effect.runPromise(isDirectoryMissing(path))).toBe(missing);
  });
});

test.each([
  ["a missing ancestor", false, false],
  ["an ancestor replaced by a file", true, false],
  ["a descendant-only watch after a rename", false, true],
] as const)(
  "files.watch marks a Workspace with %s missing until it returns",
  async (_, blocked, descendant) => {
    const parent = mkdtempSync(join(root, "case-"));
    const path = join(parent, "repo");
    const watched = descendant ? join(path, "packages", "app") : path;
    const gone = descendant ? path : parent;
    const away = `${gone}-away`;
    mkdirSync(watched, { recursive: true });

    const workspace = new Workspace({
      id: WorkspaceId.make("watched"),
      path,
      name: "watched",
      isGitRepo: true,
      worktreeRoot: `${path}.worktrees`,
      hidden: false,
      registeredAt: "2026-12-08T00:00:00Z",
    });

    const handlers = FilesRpcsLive.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          FileSearchLive({ useFff: false }),
          makeFakeBlobChannel().layer,
          EventStore.layerSqlite(":memory:")
        )
      )
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* store.commit({
          commandId: null,
          decide: () => Effect.succeed([DomainEvent.cases.WorkspaceRegistered.make({ workspace })]),
        });
        const client = yield* RpcTest.makeClient(FilesRpcs);

        const failure = client["files.watch"]({ root: watched }).pipe(Stream.runDrain, Effect.flip);

        if (descendant) {
          renameSync(watched, `${watched}-away`);
          expect(yield* failure).toMatchObject({ code: "ENOENT" });
          expect((yield* store.model).workspaces.get(workspace.id)?.missing).toBe(false);
          renameSync(`${watched}-away`, watched);
        }

        renameSync(gone, away);

        if (blocked) writeFileSync(gone, "not a directory");
        const error = yield* failure;

        expect(error).toMatchObject({
          code: blocked && process.platform !== "win32" ? "ENOTDIR" : "ENOENT",
        });
        expect((yield* store.model).workspaces.get(workspace.id)?.missing).toBe(true);

        if (blocked) rmSync(gone);
        renameSync(away, gone);
        yield* refreshWorkspacePresence(store, (yield* store.model).workspaces.values());
        expect((yield* store.model).workspaces.get(workspace.id)?.missing).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(handlers))
    );
  }
);
