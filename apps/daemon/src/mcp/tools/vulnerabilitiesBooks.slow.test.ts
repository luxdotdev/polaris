/**
 * The agent tools on a real Git Worktree (slow tier): a Sweep recorded before checkout
 * identities (ADR 0129) is read in the live Worktree's book, as the listing files it.
 */
import { expect, test } from "bun:test";
import { lstat } from "node:fs/promises";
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

/** A Sweep as a Daemon before checkout identities logged it: no identity, started `at`. */
const legacySweep = (cwd: string, id: string, at: string, endedAt: string | null = null) =>
  new Sweep({
    id: SweepId.make(id),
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
    startedAt: at,
    endedAt,
    pairing: null,
  });

test(
  "legacy Sweeps from before and after a Worktree's marker, beside a stamped one, read in the books the listing files them in",
  async () => {
    const root = await makeRepo({ "src/example.txt": "Sample text\n" });
    const outside = tempDir("polaris-tools-legacy-");
    const cwd = join(outside, "feature");

    try {
      await gitText(root, ["worktree", "add", "-b", "feature", cwd]);
      const head = await gitText(cwd, ["rev-parse", "HEAD"]);
      const { birthtimeMs } = await lstat(join(cwd, ".git"));

      if (birthtimeMs <= 0) throw new Error("The Worktree marker has no filesystem birth time");
      const beforeMarker = new Date(birthtimeMs - 60_000).toISOString();
      const afterMarker = new Date(birthtimeMs + 60_000).toISOString();

      const answers = await Effect.runPromise(
        Effect.gen(function* () {
          yield* registered(root, cwd, head);

          // S-1 ran in the checkout before this one: its book is not the live Worktree's.
          yield* commit(
            DomainEvent.cases.SweepStarted.make({
              sweep: legacySweep(cwd, "S-1", beforeMarker, beforeMarker),
            })
          );
          yield* commit(
            DomainEvent.cases.SweepStarted.make({
              sweep: legacySweep(cwd, "S-2", afterMarker),
            })
          );
          yield* record(WORKER, "Legacy flaw", "src/legacy.txt");
          yield* finish(WORKER);
          yield* start(WORKER, "stamped pass");
          yield* finish(WORKER);
          const as = toolsOf(yield* Vulnerabilities)(ROOT);

          return {
            own: yield* toolsOf(yield* Vulnerabilities)(WORKER)("vulnerabilities", {}),
            started: yield* toolsOf(yield* Vulnerabilities)(WORKER)("sweep_start", {
              scope: "another pass",
            }),
            earlier: yield* as("vulnerabilities", { checkout: "S-1" }),
            legacy: yield* as("vulnerabilities", { checkout: "S-2" }),
            stamped: yield* as("vulnerabilities", { checkout: "S-3" }),
            all: yield* as("vulnerabilities", { checkout: "all" }),
            byId: yield* as("vulnerabilities", { id: "V-1" }),
            elsewhere: yield* as("vulnerabilities", { checkout: "workspace", id: "V-1" }),
          };
        }).pipe(Effect.provide(layerAt(":memory:")))
      );

      // S-1's checkout went without a recorded removal: its book is named, never silently missing.
      for (const { text } of [answers.own, answers.started])
        expect(text).toContain(
          'S-1 · Sweeps: 1 · Open: 0 · read it with vulnerabilities { checkout: "S-1" }'
        );
      expect(answers.earlier.error).toBe(false);
      expect(answers.earlier.text).not.toContain("Legacy flaw");
      expect(answers.legacy.text).toContain("Legacy flaw");
      expect(answers.stamped.text).toContain("Legacy flaw");
      expect(answers.all.text).toContain("Legacy flaw · in S-2");
      expect(answers.all.text).toContain("S-2 · Worktree feature (S-2) · 1 high");
      expect(answers.byId.text).toContain("V-1 is in Worktree feature (S-2), not your checkout");
      expect(answers.elsewhere.text).toContain("it is in Worktree feature (S-2)");
    } finally {
      removeTempDir(outside);
      removeTempDir(root);
    }
  },
  HEAVY_GIT_MS
);
