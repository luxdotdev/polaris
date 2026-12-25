import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DomainEvent, SessionId } from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { CID, HOST } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { posixTest } from "../../platform/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { session, workspace } from "../../store/worktreeFence.testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { resumeCleanups } from "../transfers/cleanup.ts";
import { TransferStorage } from "../transfers/storage.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { CleanupLimits } from "./deadline.ts";
import { placementMarks } from "./marks.ts";
import { place, prepared } from "./repo.testing.ts";
import { removalsIn } from "./resume.ts";

const INSIDE = SessionId.make("inside");

let dir = "";

let tree = "";

beforeEach(() => {
  dir = newTempDir("cleanup-resume-");
  tree = join(dir, "tree");
  mkdirSync(tree);
});

afterEach(() => removeTempDir(dir));

const stores = () =>
  Layer.mergeAll(
    TransferStorage.layer(join(dir, "transfers.sqlite")),
    EventStore.layerSqlite(join(dir, "state.sqlite")),
    Layer.succeed(ConstellationOwner)(HOST)
  );

const restarted = () =>
  resumeCleanups.pipe(
    Layer.provideMerge(ConstellationWorktrees.layer),
    Layer.provideMerge(stores())
  );

/** A Daemon that ended while git was removing the worktree a session works in. */
const cutOff = () =>
  Effect.gen(function* () {
    yield* (yield* EventStore).commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({ workspace }),
          DomainEvent.cases.SessionCreated.make({ session: session(INSIDE, tree) }),
        ]),
    });
    yield* place(CID, prepared("/repo", tree, "polaris/a"), "A");
    yield* placementMarks(yield* TransferStorage).mark([tree], "removing");
  }).pipe(Effect.provide(stores()), Effect.runPromise);

/** A process that lists as the git removing `tree`, and runs until `gate` is deleted. */
const leftoverGit = (gate: string, deaf = "") => {
  writeFileSync(gate, "");

  return Bun.spawn(
    [
      "/bin/sh",
      "-c",
      `${deaf} while [ -e "$1" ]; do sleep 0.05; done`,
      "git",
      gate,
      "worktree",
      "remove",
      tree,
    ],
    { detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" }
  );
};

const begin = (store: EventStore["Service"]) =>
  store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.SessionStateChanged.make({
          sessionId: INSIDE,
          state: "starting",
          reason: null,
        }),
      ]),
  });

const processTest = posixTest("the processes are listed with ps");

processTest(
  "after a restart nothing starts in a worktree until the git removing it is gone",
  async () => {
    await cutOff();
    const gate = join(dir, "gate");
    const git = leftoverGit(gate);

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const storage = yield* TransferStorage;
        const started = yield* Effect.forkChild(begin(store), { startImmediately: true });

        // A commit elsewhere goes through first, so the one held had its turn.
        yield* store.commit({ commandId: null, decide: () => Effect.succeed([]) });
        expect(started.pollUnsafe()).toBeUndefined();
        expect(git.exitCode).toBeNull();
        expect((yield* storage.placements)[0]?.cleaning).toBe("removing");

        rmSync(gate);

        while (started.pollUnsafe() === undefined) yield* Effect.sleep(5);

        expect(git.exitCode).toBe(0);
        expect((yield* storage.placements)[0]?.cleaning).toBe("pending");
      }).pipe(Effect.provide(restarted()))
    );
  }
);

processTest(
  "a leftover git past the removal's limit is ended, even one that ignores SIGTERM",
  async () => {
    await cutOff();
    const git = leftoverGit(join(dir, "gate"), "trap '' TERM;");

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* begin(yield* EventStore);
        yield* Effect.promise(() => git.exited);
        expect(git.signalCode).toBe("SIGKILL");
      }).pipe(
        Effect.provide(restarted()),
        Effect.provideService(CleanupLimits, {
          checkMs: 1_000,
          removeMs: 100,
          timeouts: 3,
          waitMs: 1_000,
        })
      )
    );
  }
);

test("only a git removing exactly that worktree counts as its removal", () => {
  const listing = [
    `  12 git -c core.quotePath=false worktree remove ${tree}`,
    `  13 git worktree remove ${tree}-2`,
    `  14 git worktree remove /other`,
    `  15 git worktree add ${tree}`,
    `  16 vim ${tree}`,
    "",
  ].join("\n");

  expect(removalsIn(listing, tree)).toEqual([12]);
});
