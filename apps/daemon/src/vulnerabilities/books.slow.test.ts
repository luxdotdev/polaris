/**
 * Real Git Worktree books tests (slow tier): V-107 in-place marker replacement stays listed as
 * `replaced` beside the current book, and ADR 0129 continuity for identity-less legacy Sweeps.
 */
import { expect, test } from "bun:test";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  checkoutOfBook,
  CommandId,
  DomainEvent,
  Sweep,
  SweepId,
  VulnerabilityBookKey,
  VulnerabilityCheckout,
  VulnerabilityRpcs,
  Workspace,
  Worktree,
} from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { worktreeIdFor } from "../engine/decider.ts";
import { gitText } from "../git/git.ts";
import { HEAVY_GIT_MS, makeRepo, removeTempDir, tempDir } from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { v } from "./decider.testing.ts";
import { VulnerabilityRpcsLive } from "./rpc.ts";
import {
  AT,
  FINDER,
  finish,
  fixtureSession,
  HOME,
  layerAt,
  record,
  start,
} from "./service.testing.ts";

const served = (db: string) => Layer.provideMerge(VulnerabilityRpcsLive, layerAt(db));

const seedGitWorktree = (root: string, cwd: string, head: string) =>
  EventStore.use((store) =>
    store.commit({
      commandId: null,
      decide: () => {
        const worktreeId = worktreeIdFor(cwd);

        return Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: new Workspace({
              id: HOME,
              path: root,
              name: "Repo",
              isGitRepo: true,
              worktreeRoot: dirname(cwd),
              hidden: false,
              registeredAt: AT,
            }),
          }),
          DomainEvent.cases.WorktreeDetected.make({
            worktree: new Worktree({
              id: worktreeId,
              workspaceId: HOME,
              path: cwd,
              branch: "feature",
              head,
              createdBySessionId: null,
              isMain: false,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(FINDER, HOME, "claude", "claude-opus-5-5", {
              cwd: join(cwd, "src"),
              worktreeId: null,
            }),
          }),
        ]);
      },
    })
  );

test(
  "V-107: an in-place replaced Git Worktree keeps its older book listed as replaced and dismissable beside the new live book",
  async () => {
    const root = await makeRepo({ "src/example.txt": "Sample text\n" });
    const outside = tempDir("polaris-books-v107-");
    const cwd = join(outside, "feature");
    const db = join(outside, "state.sqlite");

    try {
      await gitText(root, ["worktree", "add", "-b", "feature", cwd]);
      const head = await gitText(cwd, ["rev-parse", "HEAD"]);

      await Effect.runPromise(
        Effect.gen(function* () {
          yield* seedGitWorktree(root, cwd, head);
          yield* start(FINDER, "before replace");
          yield* record(FINDER, "Pre-replace flaw", "src/example.txt");
          yield* finish(FINDER);
        }).pipe(Effect.provide(layerAt(db)))
      );

      // Replace the Worktree on disk without emitting WorktreeRemoved (V-107).
      await gitText(root, ["worktree", "remove", cwd]);
      await gitText(root, ["worktree", "add", cwd, "feature"]);

      const result = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* start(FINDER, "after replace");
            yield* record(FINDER, "Post-replace flaw", "src/example.txt");
            yield* finish(FINDER);

            const rpc = yield* RpcTest.makeClient(VulnerabilityRpcs);
            const books = yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });
            const replacedBook = books.books.find((b) => b.state === "replaced")!;

            const liveBook = books.books.find(
              (b) => VulnerabilityBookKey.guards.Worktree(b.key) && b.state === "live"
            )!;

            const readOld = yield* rpc["vulnerabilities.read"]({
              workspaceId: HOME,
              checkout: checkoutOfBook(replacedBook.key),
              vulnerabilityId: v(1),
            });

            const dismissedOld = yield* rpc["vulnerabilities.dismiss"]({
              commandId: CommandId.make("dismiss-replaced"),
              workspaceId: HOME,
              book: replacedBook.key,
              vulnerabilityId: v(1),
              reason: "wont-fix",
              note: "Replaced checkout",
            });

            const all = yield* rpc["vulnerabilities.list"]({
              workspaceId: HOME,
              checkout: VulnerabilityCheckout.cases.All.make({}),
            });

            return { replacedBook, liveBook, readOld, dismissedOld, all };
          })
        ).pipe(Effect.provide(served(db)))
      );

      expect(result.replacedBook).toMatchObject({
        handle: "S-1",
        state: "replaced",
        removedAt: null,
        records: 1,
      });
      expect(result.liveBook).toMatchObject({
        handle: "S-2",
        state: "live",
        records: 1,
      });
      expect(result.readOld.title).toBe("Pre-replace flaw");
      expect(result.dismissedOld.status).toBe("dismissed");
      expect(result.all.vulnerabilities.map((x) => [String(x.id), x.status])).toEqual([
        ["V-1", "dismissed"],
        ["V-2", "open"],
      ]);
    } finally {
      removeTempDir(outside);
      removeTempDir(root);
    }
  },
  HEAVY_GIT_MS
);

test(
  "ADR 0129 continuity: an identity-less legacy Sweep stays in the live book until the marker is replaced, then lists as replaced",
  async () => {
    const root = await makeRepo({ "src/example.txt": "Sample text\n" });
    const outside = tempDir("polaris-books-continuity-");
    const cwd = join(outside, "feature");
    const db = join(outside, "state.sqlite");
    const worktreeId = worktreeIdFor(cwd);

    try {
      await gitText(root, ["worktree", "add", "-b", "feature", cwd]);
      const head = await gitText(cwd, ["rev-parse", "HEAD"]);

      const markerMade = () =>
        Math.floor(statSync(join(root, ".git", "worktrees", "feature", "commondir")).mtimeMs);

      const madeAt = markerMade();

      const startedAt = new Date(madeAt + 1).toISOString();

      const legacy = new Sweep({
        id: SweepId.make("S-1"),
        workspaceId: HOME,
        worktreeId,
        checkoutGeneration: 0,
        sessionId: FINDER,
        harness: "claude",
        model: null,
        source: null,
        scope: "legacy pass",
        coverage: null,
        found: [],
        noLongerFound: [],
        fixed: [],
        startedAt,
        endedAt: null,
        pairing: null,
      });

      const beforeReplace = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* seedGitWorktree(root, cwd, head);
            const store = yield* EventStore;

            yield* store.commit({
              commandId: null,
              decide: () =>
                Effect.succeed([DomainEvent.cases.SweepStarted.make({ sweep: legacy })]),
            });

            const rpc = yield* RpcTest.makeClient(VulnerabilityRpcs);

            return yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });
          })
        ).pipe(Effect.provide(served(db)))
      );

      const legacyLive = beforeReplace.books.find((b) => b.handle === "S-1")!;

      expect(legacyLive.state).toBe("live");
      expect(
        VulnerabilityBookKey.guards.Worktree(legacyLive.key) && legacyLive.key.identity !== null
      ).toBe(true);

      // Replace marker on disk after legacy Sweep start -> continuity breaks, book becomes replaced with identity: null.
      do {
        await gitText(root, ["worktree", "remove", cwd]);
        await gitText(root, ["worktree", "add", cwd, "feature"]);
      } while (markerMade() <= madeAt);

      const afterReplace = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const rpc = yield* RpcTest.makeClient(VulnerabilityRpcs);

            return yield* rpc["vulnerabilities.books"]({ workspaceId: HOME });
          })
        ).pipe(Effect.provide(served(db)))
      );

      const legacyReplaced = afterReplace.books.find((b) => b.handle === "S-1")!;

      expect(legacyReplaced.state).toBe("replaced");
      expect(
        VulnerabilityBookKey.guards.Worktree(legacyReplaced.key) && legacyReplaced.key.identity
      ).toBeNull();
    } finally {
      removeTempDir(outside);
      removeTempDir(root);
    }
  },
  HEAVY_GIT_MS
);
