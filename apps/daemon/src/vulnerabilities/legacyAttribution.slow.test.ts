import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Attempt,
  CountSource,
  DomainEvent,
  Sweep,
  SweepCredit,
  SweepId,
  Vulnerability,
  VulnerabilityEvidence,
  VulnerabilityLocation,
  VULNERABILITY_LIMITS,
  Workspace,
} from "@polaris/protocol";
import { Effect, Layer, Predicate } from "effect";
import { attemptData } from "../constellation/data.ts";
import { LoopChecks } from "../constellation/loop/check.ts";
import { loopChecksLayer } from "../constellation/loop/host.ts";
import { L, loopedReview } from "../constellation/sweeps/loop.testing.ts";
import { ONE, TWO } from "../constellation/sweeps/testing.ts";
import { ConstellationWorktrees } from "../constellation/worktrees.ts";
import { AT, CID, LEAD, WS } from "../engine/constellation.testing.ts";
import { gitText } from "../git/git.ts";
import {
  commitAll,
  HEAVY_GIT_MS,
  makeRepo,
  removeTempDir,
  tempDir,
  write,
} from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { v } from "./decider.testing.ts";
import { Vulnerabilities } from "./service.ts";
import { as, fixtureSession, layerAt, start } from "./service.testing.ts";

const events = DomainEvent.cases;

const severity = CountSource.cases.OpenVulnerabilities.make({ severity: "high" });

const location = (path: string, line: number) =>
  VulnerabilityLocation.cases.Code.make({ path, lines: { start: line, end: line } });

const locations = Array.from({ length: VULNERABILITY_LIMITS.locations }, (_, i) =>
  location("samples.txt", i + 1)
);

const sweepId = SweepId.make("S-1");

const sweep = new Sweep({
  id: sweepId,
  workspaceId: WS,
  sessionId: LEAD,
  harness: "codex",
  model: null,
  source: null,
  scope: "Synthetic metadata",
  coverage: null,
  found: [],
  noLongerFound: [],
  fixed: [],
  startedAt: AT,
  endedAt: null,
  pairing: null,
});

const legacyRecord = new Vulnerability({
  id: v(1),
  workspaceId: WS,
  title: "Sample record",
  preExisting: true,
  severity: "high",
  locations,
  description: "Synthetic finding metadata.",
  attackScenario: "Synthetic scenario metadata.",
  suggestedFix: null,
  evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
  cwe: null,
  status: "open",
  dismissal: null,
  proposedDismissal: null,
  fingerprints: [],
  credits: [new SweepCredit({ sweepId, severity: "high", at: AT })],
  fixes: [],
  fixedBy: null,
  links: [],
  mergedInto: null,
  merged: [],
  recordedAt: AT,
  updatedAt: AT,
});

const review = (root: string, base: string, head: string) => [
  events.WorkspaceRegistered.make({
    workspace: new Workspace({
      id: WS,
      path: root,
      name: "Sample Workspace",
      isGitRepo: true,
      worktreeRoot: join(root, "worktrees"),
      hidden: false,
      registeredAt: AT,
    }),
  }),
  ...loopedReview(1, { head }).events.map((event) =>
    Predicate.isTagged(event, "AttemptStarted")
      ? events.AttemptStarted.make({
          ...event,
          attempt: new Attempt({ ...attemptData(event.attempt), worktree: root, base }),
        })
      : event
  ),
];

const commit = (recording: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(recording) })
  );

const read = Effect.gen(function* () {
  const model = yield* EventStore.use((store) => store.model);
  const graph = model.constellations.get(CID)?.graph;
  const row = model.vulnerabilities?.get(WS)?.vulnerabilities.get(v(1));

  if (graph === undefined || row === undefined) return yield* Effect.die("Missing seeded records");

  return {
    label: row.preExisting,
    locations: row.locations,
    reading: yield* (yield* LoopChecks).count(graph, severity, L),
  };
});

const runAt = <A, E>(path: string, run: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(
    run.pipe(
      Effect.provide(
        loopChecksLayer.pipe(
          Layer.provide(Layer.mock(ConstellationWorktrees)({})),
          Layer.provideMerge(layerAt(path))
        )
      )
    )
  );

const withReview = async (
  use: (db: string, root: string, history: ReadonlyArray<DomainEvent>) => Promise<void>
) => {
  const root = await makeRepo({ "samples.txt": "sample\n".repeat(locations.length) });
  const outside = tempDir("polaris-legacy-observations-");

  try {
    const base = await gitText(root, ["rev-parse", "HEAD"]);
    write(root, "round.ts", "export const sample = 42;\n");
    const head = await commitAll(root, "Add sample data");

    await use(join(outside, "events.sqlite"), root, review(root, base, head));
  } finally {
    removeTempDir(root);
    removeTempDir(outside);
  }
};

const legacyFound = (observed: VulnerabilityLocation) =>
  events.VulnerabilityFound.make({
    workspaceId: WS,
    vulnerabilityId: legacyRecord.id,
    sweepId,
    reopens: false,
    severity: "high",
    locations: [observed],
    evidence: null,
    fingerprints: [],
  });

test(
  "legacy labelled findings with capped observations count before and after SQLite hydration",
  () =>
    withReview(async (db, _root, history) => {
      const live = await runAt(
        db,
        Effect.gen(function* () {
          yield* commit([
            ...history,
            events.SweepStarted.make({ sweep }),
            events.VulnerabilityRecorded.make({ vulnerability: legacyRecord }),
            legacyFound(location("round.ts", 1)),
          ]);

          return yield* read;
        })
      );

      const hydrated = await runAt(db, read);

      expect([live, hydrated]).toMatchObject([
        { label: true, locations, reading: { count: 1, remaining: [] } },
        { label: true, locations, reading: { count: 1, remaining: [] } },
      ]);
    }),
  HEAVY_GIT_MS
);

const sample = location("samples.txt", 1);

const recordSample = (known: Vulnerability["id"] | null, by = TWO) =>
  as(
    by,
    VulnerabilityCommand.Record({
      draft: {
        title: legacyRecord.title,
        description: legacyRecord.description,
        attackScenario: legacyRecord.attackScenario,
        evidence: legacyRecord.evidence,
        locations: [sample],
        severity: "high",
        suggestedFix: null,
        cwe: null,
      },
      fingerprints: ["sample"],
      known,
    })
  );

test(
  "a verified observation stays exempt after hydration, but a legacy refind cannot be backfilled",
  () =>
    withReview(async (db, root, history) => {
      await runAt(
        db,
        Effect.gen(function* () {
          yield* commit([
            ...history,
            ...[ONE, TWO].map((id) =>
              events.SessionCreated.make({
                session: fixtureSession(id, WS, "claude", null, { cwd: root, worktreeId: null }),
              })
            ),
          ]);
          yield* start(TWO);
          yield* recordSample(null);
          yield* start(ONE);
          yield* recordSample(null, ONE);
        })
      );

      const reloaded = await runAt(db, read);

      const refound = await runAt(
        db,
        Effect.gen(function* () {
          yield* commit([legacyFound(sample)]);
          yield* recordSample(legacyRecord.id);

          return yield* read;
        })
      );

      expect([reloaded, refound, await runAt(db, read)]).toMatchObject([
        {
          label: true,
          locations: [sample],
          reading: {
            count: 0,
            remaining: [{ id: legacyRecord.id, preExisting: true, agreedBy: "session" }],
          },
        },
        { label: true, locations: [sample], reading: { count: 1, remaining: [] } },
        { label: true, locations: [sample], reading: { count: 1, remaining: [] } },
      ]);
    }),
  HEAVY_GIT_MS
);
