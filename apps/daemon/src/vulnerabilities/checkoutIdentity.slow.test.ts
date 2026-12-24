import { expect, test } from "bun:test";
import { chmodSync, copyFileSync, renameSync, statSync, utimesSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  DomainEvent,
  Sweep,
  SweepId,
  type VulnerabilityDraft,
  VulnerabilityEvidence,
  VulnerabilityFeedItem,
  VulnerabilityLocation,
  Workspace,
  Worktree,
} from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { worktreeIdFor } from "../engine/decider.ts";
import { gitText } from "../git/git.ts";
import { HEAVY_GIT_MS, makeRepo, removeTempDir, tempDir } from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { Vulnerabilities } from "./service.ts";
import { as, AT, FINDER, finish, fixtureSession, HOME, layerAt, start } from "./service.testing.ts";
import { sessionShare } from "./sessionShare.ts";

const seedCheckout = (root: string, cwd: string, head: string) =>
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
            session: fixtureSession(FINDER, HOME, "claude", null, {
              cwd: join(cwd, "src"),
              worktreeId: null,
            }),
          }),
        ]);
      },
    })
  );

const draft: VulnerabilityDraft = {
  title: "Incorrect heading in generated sample",
  severity: "high",
  locations: [
    VulnerabilityLocation.cases.Code.make({ path: "src/example.txt", lines: { start: 1, end: 1 } }),
  ],
  description: "The sample caption does not match its heading.",
  attackScenario: "This fixture only contains sample text.",
  suggestedFix: null,
  evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
  cwe: null,
};

const recordSample = () =>
  as(
    FINDER,
    VulnerabilityCommand.Record({ draft, fingerprints: fingerprintsOf(draft, null), known: null })
  );

const sweep = Effect.gen(function* () {
  yield* start(FINDER);
  yield* recordSample();

  return yield* finish(FINDER);
});

test(
  "a manually replaced Git Worktree at the same path, branch and HEAD starts a fresh book",
  async () => {
    const root = await makeRepo({ "src/example.txt": "Sample text\n" });
    const outside = tempDir("polaris-checkout-identity-");
    const cwd = join(outside, "feature");
    const db = join(outside, "state.sqlite");
    const id = worktreeIdFor(cwd);

    try {
      await gitText(root, ["worktree", "add", "-b", "feature", cwd]);
      const head = await gitText(cwd, ["rev-parse", "HEAD"]);

      await Effect.runPromise(
        Effect.gen(function* () {
          yield* seedCheckout(root, cwd, head);
          const first = yield* sweep;
          expect([...first.vulnerabilities.keys()].map(String)).toEqual(["V-1"]);
        }).pipe(Effect.provide(layerAt(db)))
      );

      await gitText(cwd, ["commit", "--allow-empty", "-qm", "Keep the checkout"]);
      const replacementHead = await gitText(cwd, ["rev-parse", "HEAD"]);

      const items = await Effect.runPromise(
        Effect.gen(function* () {
          const service = yield* Vulnerabilities;
          expect([...(yield* service.book(HOME, id)).sweeps.keys()].map(String)).toEqual(["S-1"]);

          const replace = Effect.gen(function* () {
            yield* Effect.promise(async () => {
              await gitText(root, ["worktree", "remove", cwd]);
              await gitText(root, ["worktree", "add", cwd, "feature"]);
              expect(await gitText(cwd, ["rev-parse", "HEAD"])).toBe(replacementHead);
            });

            const current = yield* service.book(HOME, id);
            expect([...current.sweeps.keys()]).toEqual([]);
            expect([...current.vulnerabilities.keys()]).toEqual([]);
            expect([...(yield* service.agentBook(HOME, FINDER)).vulnerabilities.keys()]).toEqual(
              []
            );

            yield* start(FINDER);
          });

          const updates = yield* service.watch(HOME, id).pipe(
            Stream.take(2),
            Stream.zipWithIndex,
            Stream.tap(([, index]) => (index === 0 ? replace : Effect.void)),
            Stream.map(([item]) => item),
            Stream.runCollect
          );

          yield* recordSample();
          const next = yield* finish(FINDER);
          expect([...next.sweeps.keys()].map(String)).toEqual(["S-2"]);
          expect([...next.vulnerabilities.keys()].map(String)).toEqual(["V-2"]);

          return updates;
        }).pipe(Effect.provide(layerAt(db)))
      );

      expect(
        items.filter(VulnerabilityFeedItem.guards.Snapshot).map(({ list }) => list)
      ).toMatchObject([
        { sweeps: [{ id: "S-1" }], vulnerabilities: [{ id: "V-1" }] },
        { sweeps: [{ id: "S-2" }], vulnerabilities: [] },
      ]);

      const reopened = await Effect.runPromise(
        Vulnerabilities.use((service) => service.book(HOME, id)).pipe(Effect.provide(layerAt(db)))
      );

      expect([...reopened.sweeps.keys()].map(String)).toEqual(["S-2"]);
      expect([...reopened.vulnerabilities.keys()].map(String)).toEqual(["V-2"]);
    } finally {
      removeTempDir(outside);
      removeTempDir(root);
    }
  },
  HEAVY_GIT_MS
);

test(
  "a Worktree whose .git file is rewritten in place or replaced by a copy keeps its book (V-107)",
  async () => {
    const root = await makeRepo();
    const outside = tempDir("polaris-checkout-identity-copy-");
    const cwd = join(outside, "feature");
    const marker = join(cwd, ".git");

    try {
      await gitText(root, ["worktree", "add", "-b", "feature", cwd]);
      const head = await gitText(cwd, ["rev-parse", "HEAD"]);

      await Effect.runPromise(
        Effect.gen(function* () {
          yield* seedCheckout(root, cwd, head);
          yield* sweep;
          copyFileSync(marker, `${marker}.new`);
          renameSync(`${marker}.new`, marker);
          chmodSync(marker, 0o600);
          yield* Effect.promise(() => gitText(root, ["worktree", "repair", cwd]));

          const book = yield* Vulnerabilities.use((s) => s.book(HOME, worktreeIdFor(cwd)));
          expect([...book.sweeps.keys()].map(String)).toEqual(["S-1"]);
          expect([...book.vulnerabilities.keys()].map(String)).toEqual(["V-1"]);
        }).pipe(Effect.provide(layerAt(join(outside, "state.sqlite"))))
      );
    } finally {
      removeTempDir(outside);
      removeTempDir(root);
    }
  },
  HEAVY_GIT_MS
);

test(
  "touching commondir keeps the checkout's book and the session's share of it (V-549)",
  async () => {
    const root = await makeRepo();
    const outside = tempDir("polaris-checkout-identity-touch-");
    const cwd = join(outside, "feature");

    try {
      await gitText(root, ["worktree", "add", "-b", "feature", cwd]);
      const head = await gitText(cwd, ["rev-parse", "HEAD"]);
      const admin = await gitText(cwd, ["rev-parse", "--absolute-git-dir"]);

      await Effect.runPromise(
        Effect.gen(function* () {
          yield* seedCheckout(root, cwd, head);
          yield* sweep;
          const book = Vulnerabilities.use((s) => s.book(HOME, worktreeIdFor(cwd)));
          const share = sessionShare(yield* book, FINDER);
          expect(share).toBeGreaterThan(0);

          // Forward, then back past the directory's own creation.
          for (const at of [new Date(Date.now() + 60_000), new Date("2020-01-01")]) {
            utimesSync(join(admin, "commondir"), at, at);
            const now = yield* book;
            expect([...now.vulnerabilities.keys()].map(String)).toEqual(["V-1"]);
            expect(sessionShare(now, FINDER)).toBe(share);
          }
        }).pipe(Effect.provide(layerAt(join(outside, "state.sqlite"))))
      );
    } finally {
      removeTempDir(outside);
      removeTempDir(root);
    }
  },
  HEAVY_GIT_MS
);

/** The identity Sweeps were stamped with before V-549: the directory's name and `commondir`'s mtime. */
const beforeV549 = async (cwd: string) => {
  const admin = await gitText(cwd, ["rev-parse", "--absolute-git-dir"]);
  const { mtimeNs } = statSync(join(admin, "commondir"), { bigint: true });

  return `gitdir:${basename(admin)}:${mtimeNs}`;
};

test.each([
  ["without an identity", undefined],
  // The .git file's device, inode and creation time, as Sweeps before ENG-1764 were stamped.
  ["with a former identity", () => "16777231:757423998:1796784016948964869"],
  ["with commondir's time in its identity", beforeV549],
])(
  "an older Sweep %s stays with the original linked Worktree only",
  async (_, stampOf) => {
    const root = await makeRepo();
    const outside = tempDir("polaris-checkout-identity-legacy-");
    const cwd = join(outside, "feature");
    const db = join(outside, "state.sqlite");
    const worktreeId = worktreeIdFor(cwd);

    try {
      await gitText(root, ["worktree", "add", "-b", "feature", cwd]);
      const head = await gitText(cwd, ["rev-parse", "HEAD"]);
      const checkoutIdentity = await stampOf?.(cwd);
      const startedAt = new Date().toISOString();
      const sweepId = SweepId.make("S-1");

      const stamped = {
        id: sweepId,
        workspaceId: HOME,
        worktreeId,
        checkoutGeneration: 0,
        sessionId: FINDER,
        harness: "claude",
        model: null,
        source: null,
        scope: "Synthetic sample text",
        coverage: null,
        found: [],
        noLongerFound: [],
        fixed: [],
        startedAt,
        endedAt: null,
        pairing: null,
      };

      const legacy = new Sweep(
        checkoutIdentity === undefined ? stamped : { ...stamped, checkoutIdentity }
      );

      await Effect.runPromise(
        Effect.gen(function* () {
          yield* seedCheckout(root, cwd, head);
          const store = yield* EventStore;

          yield* store.commit({
            commandId: null,
            decide: () => Effect.succeed([DomainEvent.cases.SweepStarted.make({ sweep: legacy })]),
          });
        }).pipe(Effect.provide(layerAt(db)))
      );

      const show = () =>
        Effect.runPromise(
          Vulnerabilities.use((service) => service.book(HOME, worktreeId)).pipe(
            Effect.provide(layerAt(db))
          )
        );

      expect([...(await show()).sweeps.keys()]).toEqual([sweepId]);

      // Windows still dates a Worktree by commondir for these older Sweeps.
      if (process.platform !== "win32") {
        const admin = await gitText(cwd, ["rev-parse", "--absolute-git-dir"]);
        const later = new Date(Date.now() + 60_000);
        utimesSync(join(admin, "commondir"), later, later);
        expect([...(await show()).sweeps.keys()]).toEqual([sweepId]);
      }

      await gitText(root, ["worktree", "remove", cwd]);
      await gitText(root, ["worktree", "add", cwd, "feature"]);

      expect([...(await show()).sweeps.keys()]).toEqual([]);
    } finally {
      removeTempDir(outside);
      removeTempDir(root);
    }
  },
  HEAVY_GIT_MS
);
