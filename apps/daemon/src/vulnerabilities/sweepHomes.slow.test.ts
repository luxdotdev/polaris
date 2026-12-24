/**
 * `seenIn`'s `sweepHomes` over a real Git Worktree (slow tier): each Sweep maps to the book the
 * listing files it in, ADR 0129's continuity rule for identity-less legacy Sweeps included.
 */
import { expect, test } from "bun:test";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  bookKeyOfSweep,
  DomainEvent,
  sameBook,
  Sweep,
  SweepId,
  VulnerabilityCheckout,
  Workspace,
  Worktree,
} from "@polaris/protocol";
import { Effect } from "effect";
import { worktreeIdFor } from "../engine/decider.ts";
import { gitText } from "../git/git.ts";
import { HEAVY_GIT_MS, makeRepo, removeTempDir, tempDir } from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { AT, FINDER, fixtureSession, HOME, layerAt, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

const legacySweep = (id: string, cwd: string, startedAt: string) =>
  new Sweep({
    id: SweepId.make(id),
    workspaceId: HOME,
    worktreeId: worktreeIdFor(cwd),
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
    endedAt: startedAt,
    pairing: null,
  });

const seeded = (root: string, cwd: string, head: string, afterMarker: string) => [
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
      id: worktreeIdFor(cwd),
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
  // Before the Worktree was made: another checkout's legacy Sweep.
  DomainEvent.cases.SweepStarted.make({
    sweep: legacySweep("S-1", cwd, "2000-01-01T00:00:00.000Z"),
  }),
  // After it: ADR 0129 files it in the live book, though it carries no identity.
  DomainEvent.cases.SweepStarted.make({ sweep: legacySweep("S-2", cwd, afterMarker) }),
];

test(
  "seenIn's sweepHomes files each Sweep where the listing does, legacy Sweeps from before and after the marker included",
  async () => {
    const root = await makeRepo({ "src/example.txt": "Sample text\n" });
    const outside = tempDir("polaris-sweep-homes-");
    const cwd = join(outside, "feature");

    try {
      await gitText(root, ["worktree", "add", "-b", "feature", cwd]);
      const head = await gitText(cwd, ["rev-parse", "HEAD"]);
      const adminDir = await gitText(cwd, ["rev-parse", "--absolute-git-dir"]);
      const markerMade = Math.floor(statSync(join(adminDir, "commondir")).mtimeMs);
      const afterMarker = new Date(markerMade + 1).toISOString();

      const seen = await Effect.runPromise(
        Effect.gen(function* () {
          const store = yield* EventStore;

          yield* store.commit({
            commandId: null,
            decide: () => Effect.succeed(seeded(root, cwd, head, afterMarker)),
          });
          yield* start(FINDER, "stamped pass");

          return yield* (yield* Vulnerabilities).seenIn(
            FINDER,
            HOME,
            VulnerabilityCheckout.cases.All.make({})
          );
        }).pipe(Effect.provide(layerAt(join(outside, "state.sqlite"))))
      );

      const listedIn = (id: string) => {
        const key = seen.sweepHomes.get(SweepId.make(id))!;

        return seen.books.books.find((book) => sameBook(book.key, key))?.state;
      };

      const live = seen.books.books.find((book) => book.state === "live" && book.sweeps === 2);
      const legacyAfter = seen.book.sweeps.get(SweepId.make("S-2"))!;

      expect([...seen.sweepHomes.keys()].map(String).toSorted()).toEqual(["S-1", "S-2", "S-3"]);
      expect(["S-1", "S-2", "S-3"].map(listedIn)).toEqual(["replaced", "live", "live"]);
      expect(sameBook(seen.sweepHomes.get(SweepId.make("S-2"))!, live!.key)).toBe(true);
      // The key a Sweep carries alone names no listed book for S-2: only the map does.
      expect(sameBook(bookKeyOfSweep(legacyAfter), live!.key)).toBe(false);
    } finally {
      removeTempDir(outside);
      removeTempDir(root);
    }
  },
  HEAVY_GIT_MS
);
