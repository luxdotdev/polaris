import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Effect, Exit, Layer, Option, Queue, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { makeFakeBlobChannel } from "../files/testing.ts";
import { gitText } from "./git.ts";
import { GitRpcs, GitRpcsLive } from "./GitRpcs.ts";
import { gitStatus } from "./status.ts";
import { makeRepo, removeTempDir, tempDir, write } from "./testing.ts";
import { nativeWatchesLive } from "../files/fsevents.ts";
import { subscribeDirectoryChanges } from "../files/watch.ts";
import { gitDirsOf, watchGitState } from "./watch.ts";
import { stillWaiting } from "../../../../tooling/test/stillWaiting.ts";

/** Not a name `git.watch` counts as git's state. */
const MARKER = "polaris-marker";

const cleanup: Array<() => void> = [];

afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

/**
 * Moves a file of git's state that no command here reads, until `seen` says a watch reported
 * it: a native watch may start some time after it is asked for.
 */
const armed = async (gitDir: string, seen: () => boolean) => {
  const arrived = stillWaiting(() => "the watch to report a change");

  while (!seen()) {
    writeFileSync(join(gitDir, "ORIG_HEAD"), `${Date.now()}\n`);
    await Bun.sleep(20);
  }

  arrived();
};

/**
 * Resolves once every change made in `dir` so far has been reported: a file git's state doesn't
 * include is written there, and a directory's watch reports changes in order.
 */
const caughtUp = async (dir: string) => {
  let reported = false;

  const stop = subscribeDirectoryChanges(dir, (path) => {
    if (basename(path) === MARKER) reported = true;
  });

  await nativeWatchesLive();

  while (!reported) {
    writeFileSync(join(dir, MARKER), `${Date.now()}\n`);
    await Bun.sleep(20);
  }

  stop();
};

/** Watches `cwd` and counts changes, once it reports them and setup's own have stopped. */
const watching = async (cwd: string) => {
  let count = 0;
  const dirs = await gitDirsOf(cwd);
  const stop = watchGitState(dirs, () => count++);
  cleanup.push(stop);
  // Changes since the last `next`: on Windows they arrive while the git call is still running.
  let seen = 0;

  const watch = {
    count: () => count,
    /** Resolves once a change has arrived; none leaves the test here until it times out. */
    next: async () => {
      while (count === seen) await Bun.sleep(20);
      seen = count;
    },
    /** Resolves once every change made so far is counted, and says whether there was one. */
    settled: async () => {
      const logs = join(dirs.gitDir, "logs");
      await caughtUp(dirs.gitDir);

      if (existsSync(logs)) await caughtUp(logs);
      const arrived = count > seen;
      seen = count;

      return arrived;
    },
  };

  await armed(dirs.gitDir, () => count > 0);

  await watch.settled();

  return watch;
};

const repo = async () => {
  const root = await makeRepo({ "a.txt": "one\n", "b.txt": "one\n" });
  cleanup.push(() => removeTempDir(root));

  return root;
};

describe("watchGitState", () => {
  // Each of these changes `git status` without touching the working tree's files.
  test.each([
    ["git add", ["add", "a.txt"]],
    ["git commit", ["commit", "-qam", "two"]],
    ["git reset", ["reset", "-q", "a.txt"]],
    ["git checkout -b", ["checkout", "-qb", "other"]],
    // Moves the index and HEAD's reflog.
    ["git stash", ["stash", "-q"]],
  ])("an external %s is seen", async (_name, args) => {
    const root = await repo();
    write(root, "a.txt", "two\n");
    await gitText(root, ["add", "a.txt"]);
    write(root, "a.txt", "three\n");
    const watch = await watching(root);

    await gitText(root, args);

    await watch.next();
  });

  test("an external git fetch that brings commits is seen, so behind moves", async () => {
    const root = await repo();
    const bare = tempDir("polaris-bare-");
    const parent = tempDir("polaris-other-");
    cleanup.push(() => removeTempDir(bare));
    cleanup.push(() => removeTempDir(parent));
    await gitText(bare, ["init", "-q", "--bare", "-b", "main"]);
    await gitText(root, ["remote", "add", "origin", bare]);
    await gitText(root, ["push", "-q", "-u", "origin", "main"]);
    const other = join(parent, "clone");
    await gitText(parent, ["clone", "-q", bare, other]);

    const who = [
      "-c",
      "user.name=O",
      "-c",
      "user.email=o@example.com",
      "-c",
      "commit.gpgsign=false",
    ];

    await gitText(other, [...who, "commit", "-q", "--allow-empty", "-m", "theirs"]);
    await gitText(other, ["push", "-q", "origin", "main"]);
    const watch = await watching(root);

    await gitText(root, ["fetch", "-q", "origin"]);

    await watch.next();
    expect((await gitStatus(root)).behind).toBe(1);
  });

  test("the Daemon's own git.status doesn't count, or each refetch would set off the next", async () => {
    const root = await repo();
    write(root, "a.txt", "two\n");
    // Same content, older mtime: the index's stat is stale, so a locking status would rewrite it.
    utimesSync(join(root, "b.txt"), 1_000_000, 1_000_000);
    const watch = await watching(root);

    await gitStatus(root);

    expect(await watch.settled()).toBe(false);
  });

  test("a linked worktree's git dir, outside its root, is watched", async () => {
    const root = await repo();
    const linked = join(tempDir("polaris-linked-"), "wt");
    cleanup.push(() => removeTempDir(join(linked, "..")));
    await gitText(root, ["worktree", "add", "-q", linked]);
    write(linked, "a.txt", "two\n");
    const watch = await watching(linked);

    await gitText(linked, ["add", "a.txt"]);

    await watch.next();
  });

  test("a Workspace in a subfolder of the repository is watched", async () => {
    const root = await repo();
    mkdirSync(join(root, "pkg"));
    const watch = await watching(join(root, "pkg"));

    write(root, "a.txt", "two\n");
    await gitText(root, ["add", "a.txt"]);

    await watch.next();
  });

  test("an empty commit, which moves only HEAD's reflog and the branch ref, is seen", async () => {
    const root = await makeRepo({});
    cleanup.push(() => removeTempDir(root));
    write(root, "a.txt", "one\n");
    await gitText(root, ["add", "a.txt"]);
    await gitText(root, ["commit", "-qm", "first"]);
    const watch = await watching(root);

    // Only HEAD's reflog and the branch ref move on an empty commit.
    await gitText(root, ["commit", "-q", "--allow-empty", "-m", "second"]);

    await watch.next();
  });

  test("a reflog that appears after the watch opens is watched too", async () => {
    const root = await makeRepo({});
    cleanup.push(() => removeTempDir(root));
    const watch = await watching(root);

    // The first commit creates .git/logs; settle its own events before the reflog moves.
    write(root, "a.txt", "one\n");
    await gitText(root, ["add", "a.txt"]);
    await gitText(root, ["commit", "-qm", "first"]);
    await watch.next();

    await watch.settled();

    // Only the reflog moves: a real commit also rewrites the index, which hides a dead logs watch.
    appendFileSync(join(root, ".git", "logs", "HEAD"), "moved\n");

    await watch.next();
  });

  test("stopping releases the watch", async () => {
    const root = await repo();
    const watch = await watching(root);
    cleanup.pop()?.();

    write(root, "a.txt", "two\n");
    await gitText(root, ["add", "a.txt"]);

    expect(await watch.settled()).toBe(false);
  });
});

describe("git.watch", () => {
  const handlers = GitRpcsLive.pipe(Layer.provide(makeFakeBlobChannel().layer));

  test("streams an item after an external git add", async () => {
    const root = await repo();
    write(root, "a.txt", "two\n");

    const exit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* RpcTest.makeClient(GitRpcs);
          const items = yield* client["git.watch"]({ cwd: root }, { asQueue: true });
          const { gitDir } = yield* Effect.promise(() => gitDirsOf(root));
          yield* Effect.promise(() => armed(gitDir, () => Queue.sizeUnsafe(items) > 0));

          // Until the probes' own items have stopped, one can't be told from the add's.
          while (
            Option.isSome(yield* Queue.take(items).pipe(Effect.timeoutOption("250 millis")))
          ) {}

          yield* Effect.promise(() => gitText(root, ["add", "a.txt"]));

          return yield* Queue.take(items);
        }).pipe(Effect.provide(handlers))
      )
    );

    expect(Exit.isSuccess(exit)).toBe(true);
  });

  test("fails outside a git checkout", async () => {
    const plain = tempDir("polaris-plain-");
    cleanup.push(() => removeTempDir(plain));

    const exit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* RpcTest.makeClient(GitRpcs);

          return yield* client["git.watch"]({ cwd: plain }).pipe(Stream.runHead);
        }).pipe(Effect.provide(handlers))
      )
    );

    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("GitError");
  });
});
