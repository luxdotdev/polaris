import { expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RequestsSnapshot } from "@polaris/protocol";
import { Effect, PubSub, Queue, Stream } from "effect";
import { FileSearch } from "../files/FileSearch.ts";
import type { FileChange } from "../files/search/types.ts";
import { tempDir } from "../platform/tempDir.testing.ts";
import { watchSnapshot } from "./rpcs.ts";

/** A tree watcher that never arms, as on a slow first index. */
const unarmed = FileSearch.of({
  searchPaths: () => Effect.succeed([]),
  grep: () => Effect.succeed([]),
  watchIndexedFile: () => Effect.void,
  watch: () => Stream.never,
  backendOf: () => Effect.succeed(null),
});

const snapshotPaths = (snapshot: RequestsSnapshot) => snapshot.files.map((file) => file.path);

/** macOS reports only the root when it drops a change; the checkout's name may hold a dot. */
for (const [source, name] of [
  ["tree", "my.app"],
  ["directory", "my.app"],
] as const)
  test(`a change the ${source} watch reports only as the root of ${name} reloads (ENG-1748)`, async () => {
    const root = join(realpathSync(tempDir("rq-root-")), name);
    mkdirSync(join(root, "deep.d"), { recursive: true });

    const files = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const tree = yield* Queue.unbounded<ReadonlyArray<FileChange>>();
          const snapshots = yield* Queue.unbounded<ReadonlyArray<string>>();
          const search = FileSearch.of({ ...unarmed, watch: () => Stream.fromQueue(tree) });

          yield* Effect.forkScoped(
            Stream.runForEach(watchSnapshot(search, root, 10), (snapshot) =>
              Queue.offer(snapshots, snapshotPaths(snapshot))
            )
          );
          expect(yield* Queue.take(snapshots)).toEqual([]);
          // No directory watch covers deep.d/: only a report naming the root can say it changed.
          writeFileSync(join(root, "deep.d", "new.http"), "### New\nGET https://b.example/\n");

          // A write in the root is reported as the folder once it settles; the tree says so itself.
          for (let turn = 0; (yield* Queue.size(snapshots)) === 0; turn++) {
            if (turn % 50 === 0) {
              if (source === "tree") yield* Queue.offer(tree, [{ path: root, kind: "modified" }]);
              else writeFileSync(join(root, "notes.txt"), String(turn));
            }

            yield* Effect.sleep("20 millis");
          }

          return yield* Queue.take(snapshots);
        })
      )
    );

    expect(files).toEqual(["deep.d/new.http"]);
  }, 30_000);

test("a save from Requests reaches an open watch before the tree watcher has armed", async () => {
  const root = tempDir("rq-watch-");
  writeFileSync(join(root, "api.http"), "### List\nGET https://a.example/\n");
  mkdirSync(join(root, "deep", "er"), { recursive: true });

  const files = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const saves = yield* PubSub.unbounded<string>();
        const snapshots = yield* Queue.unbounded<ReadonlyArray<string>>();

        yield* Effect.forkScoped(
          Stream.runForEach(watchSnapshot(unarmed, root, 10, saves), (snapshot) =>
            Queue.offer(
              snapshots,
              snapshot.files.map((file) => file.path)
            )
          )
        );

        const take = Queue.take(snapshots).pipe(Effect.timeout("15 seconds"));
        expect(yield* take).toEqual(["api.http"]);

        // No directory watch covers deep/er: only the save itself can tell the watch.
        writeFileSync(join(root, "deep", "er", "new.http"), "### New\nGET https://b.example/\n");
        yield* PubSub.publish(saves, root);

        return yield* take;
      })
    )
  );

  expect(files).toEqual(["api.http", "deep/er/new.http"]);
}, 60_000);
