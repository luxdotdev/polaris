/**
 * The agent tools on a real Git Worktree (slow tier): a Sweep recorded before checkout
 * identities (ADR 0129) is read in the live Worktree's book, as the listing files it.
 */
import { expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { DomainEvent, SessionId, Sweep, SweepId, Workspace, Worktree } from "@polaris/protocol";
import { Effect } from "effect";
import { worktreeIdFor } from "../../engine/decider.ts";
import { gitText } from "../../git/git.ts";
import { HEAVY_GIT_MS, makeRepo, removeTempDir, tempDir } from "../../git/testing.ts";
import {
  AT,
  finish,
  fixtureSession,
  HOME,
  layerAt,
  record,
  start,
} from "../../vulnerabilities/service.testing.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { commit, toolsOf } from "./vulnerabilitiesBooks.testing.ts";

const ROOT = SessionId.make("s-root");

const WORKER = SessionId.make("s-feature");

/** The repository as HOME, its Worktree `feature`, a session in each. */
const registered = (root: string, cwd: string, head: string) =>
  commit(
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
      session: fixtureSession(ROOT, HOME, "claude", "claude-opus-5-5", {
        cwd: root,
        worktreeId: null,
      }),
    }),
    DomainEvent.cases.SessionCreated.make({
      session: fixtureSession(WORKER, HOME, "claude", "claude-opus-5-5", {
        cwd,
        worktreeId: worktreeIdFor(cwd),
      }),
    })
  );

/** S-1 as a Daemon before checkout identities logged it: no identity, started after the marker. */
const legacySweep = (cwd: string) =>
  new Sweep({
    id: SweepId.make("S-1"),
    workspaceId: HOME,
    worktreeId: worktreeIdFor(cwd),
    checkoutGeneration: 0,
    sessionId: WORKER,
    harness: "claude",
    model: null,
    source: null,
    scope: "legacy pass",
    coverage: null,
    found: [],
    noLongerFound: [],
    fixed: [],
    startedAt: new Date().toISOString(),
    endedAt: null,
    pairing: null,
  });

test(
  "a legacy Sweep's records read in the live Worktree's book, by its handle, a newer Sweep's, all and id",
  async () => {
    const root = await makeRepo({ "src/example.txt": "Sample text\n" });
    const outside = tempDir("polaris-tools-legacy-");
    const cwd = join(outside, "feature");

    try {
      await gitText(root, ["worktree", "add", "-b", "feature", cwd]);
      const head = await gitText(cwd, ["rev-parse", "HEAD"]);

      const answers = await Effect.runPromise(
        Effect.gen(function* () {
          yield* registered(root, cwd, head);
          yield* commit(DomainEvent.cases.SweepStarted.make({ sweep: legacySweep(cwd) }));
          yield* record(WORKER, "Legacy flaw", "src/example.txt");
          yield* finish(WORKER);
          yield* start(WORKER, "stamped pass");
          yield* finish(WORKER);
          const as = toolsOf(yield* Vulnerabilities)(ROOT);

          return {
            legacy: yield* as("vulnerabilities", { checkout: "S-1" }),
            stamped: yield* as("vulnerabilities", { checkout: "S-2" }),
            all: yield* as("vulnerabilities", { checkout: "all" }),
            byId: yield* as("vulnerabilities", { id: "V-1" }),
            elsewhere: yield* as("vulnerabilities", { checkout: "workspace", id: "V-1" }),
          };
        }).pipe(Effect.provide(layerAt(":memory:")))
      );

      expect(answers.legacy.text).toContain("Legacy flaw");
      expect(answers.stamped.text).toContain("Legacy flaw");
      expect(answers.all.text).toContain("Legacy flaw · in S-1");
      expect(answers.all.text).toContain("S-1 · Worktree feature (S-1) · 1 high");
      expect(answers.byId.text).toContain("V-1 is in Worktree feature (S-1), not your checkout");
      expect(answers.elsewhere.text).toContain("it is in Worktree feature (S-1)");
    } finally {
      removeTempDir(outside);
      removeTempDir(root);
    }
  },
  HEAVY_GIT_MS
);
