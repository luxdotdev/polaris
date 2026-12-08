import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    // Windows stat reports a path through a file as ENOENT, so it counts as missing there.
    ["a path through a file (ENOTDIR)", join(root, "file", "below"), process.platform === "win32"],
    ["a directory it may not read (EACCES)", join(locked, "inside"), false],
  ])("%s", async (_, path, missing) => {
    expect(await Effect.runPromise(isDirectoryMissing(path))).toBe(missing);
  });
});

test("a refused files.watch marks its registered Workspace missing until the next successful presence check", async () => {
  const path = join(root, "returned");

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
      const error = yield* client["files.watch"]({ root: path }).pipe(Stream.runDrain, Effect.flip);
      expect(error).toMatchObject({ code: "ENOENT" });
      expect((yield* store.model).workspaces.get(workspace.id)?.missing).toBe(true);

      mkdirSync(path);
      yield* refreshWorkspacePresence(store, (yield* store.model).workspaces.values());
      expect((yield* store.model).workspaces.get(workspace.id)?.missing).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(handlers))
  );
});
