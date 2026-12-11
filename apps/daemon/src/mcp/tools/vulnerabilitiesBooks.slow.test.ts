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

/** A Sweep as a Daemon before checkout identities logged it: no identity, started `at`. */
const legacySweep = (cwd: string, id: string, at: string) =>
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
    endedAt: null,
    pairing: null,
  });

/** Before the Worktree's marker existed: its book is the identity-less one, not the live one. */
const BEFORE_MARKER = "2000-01-01T00:00:00.000Z";

test(
  "legacy Sweeps from before and after a Worktree's marker, beside a stamped one, read in the books the listing files them in",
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

          for (const [id, at, title] of [
            ["S-1", BEFORE_MARKER, "Earlier legacy flaw"],
            ["S-2", new Date().toISOString(), "Legacy flaw"],
          ] as const) {
            yield* commit(DomainEvent.cases.SweepStarted.make({ sweep: legacySweep(cwd, id, at) }));
            yield* record(WORKER, title, `src/${id}.txt`);
            yield* finish(WORKER);
          }

          yield* start(WORKER, "stamped pass");
          yield* finish(WORKER);
          const as = toolsOf(yield* Vulnerabilities)(ROOT);

          return {
            earlier: yield* as("vulnerabilities", { checkout: "S-1" }),
            legacy: yield* as("vulnerabilities", { checkout: "S-2" }),
            stamped: yield* as("vulnerabilities", { checkout: "S-3" }),
            all: yield* as("vulnerabilities", { checkout: "all" }),
            byId: yield* as("vulnerabilities", { id: "V-2" }),
            elsewhere: yield* as("vulnerabilities", { checkout: "workspace", id: "V-2" }),
          };
        }).pipe(Effect.provide(layerAt(":memory:")))
      );

      const titles = (text: string) =>
        ["Earlier legacy flaw", "Legacy flaw ·"].filter((title) => text.includes(title));

      expect({
        earlier: titles(answers.earlier.text),
        legacy: titles(answers.legacy.text),
        stamped: titles(answers.stamped.text),
      }).toEqual({
        earlier: ["Earlier legacy flaw"],
        legacy: ["Legacy flaw ·"],
        stamped: ["Legacy flaw ·"],
      });
      expect(answers.all.text).toContain("Legacy flaw · in S-2");
      expect(answers.all.text).toContain("Earlier legacy flaw · in S-1");
      expect(answers.all.text).toContain("S-2 · Worktree feature (S-2) · 1 high");
      expect(answers.byId.text).toContain("V-2 is in Worktree feature (S-2), not your checkout");
      expect(answers.elsewhere.text).toContain("it is in Worktree feature (S-2)");
    } finally {
      removeTempDir(outside);
      removeTempDir(root);
    }
  },
  HEAVY_GIT_MS
);
