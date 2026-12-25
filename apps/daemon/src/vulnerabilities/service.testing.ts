/** A real store with Workspaces and Agent Sessions on named Harnesses and Models, for the Vulnerabilities tests. */
import {
  AgentSession,
  CommandId,
  DomainEvent,
  type HarnessKind,
  LayerRun,
  LineRange,
  type ModelId,
  ReviewSubject,
  RiskFinding,
  RiskFindingId,
  RiskSummary,
  RiskSummaryId,
  RiskSummaryKey,
  RiskSummaryLayers,
  RiskSummaryRef,
  SessionId,
  SweepCoverage,
  type VulnerabilityId,
  Workspace,
  WorkspaceId,
  type WorktreeId,
} from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { draft } from "./decider.testing.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { Vulnerabilities } from "./service.ts";

export const AT = "2026-12-04T10:00:00.000Z";

export const HOME = WorkspaceId.make("ws-home");

export const AWAY = WorkspaceId.make("ws-away");

export const FINDER = SessionId.make("s-finder");

export const FIXER = SessionId.make("s-fixer");

export const VERIFIER = SessionId.make("s-verifier");

export const OUTSIDER = SessionId.make("s-outsider");

/** A HOME session left on its Harness's default: the Daemon doesn't know its Model. */
export const DEFAULTED = SessionId.make("s-defaulted");

const workspace = (id: WorkspaceId) =>
  new Workspace({
    id,
    path: `/code/${id}`,
    name: id,
    isGitRepo: false,
    worktreeRoot: `/code/${id}.worktrees`,
    hidden: false,
    registeredAt: AT,
  });

export const fixtureSession = (
  id: SessionId,
  workspaceId: WorkspaceId,
  harness: HarnessKind,
  model: ModelId | null,
  placement: { cwd: string; worktreeId: WorktreeId | null } = {
    cwd: `/code/${workspaceId}`,
    worktreeId: null,
  }
) =>
  new AgentSession({
    id,
    workspaceId,
    harness,
    title: id,
    ...placement,
    state: "idle",
    permissionMode: "supervised",
    model,
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: AT,
    updatedAt: AT,
  });

/** HOME holds a finder and a fixer on one Model and a verifier on another Harness; AWAY one outsider. */
export const seed = Effect.flatMap(EventStore, (store) =>
  store.commit({
    commandId: CommandId.make("seed"),
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({ workspace: workspace(HOME) }),
        DomainEvent.cases.WorkspaceRegistered.make({ workspace: workspace(AWAY) }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(FINDER, HOME, "claude", "claude-opus-5-5"),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(FIXER, HOME, "claude", "claude-opus-5-5"),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(VERIFIER, HOME, "codex", "gpt-6.1-sol"),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(OUTSIDER, AWAY, "claude", "claude-opus-5-5"),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(DEFAULTED, HOME, "claude", "default"),
        }),
      ]),
  })
);

/** The store in `filename` and the service over it. */
export const layerAt = (filename: string) =>
  Layer.provideMerge(Vulnerabilities.layer, EventStore.layerSqlite(filename));

let commands = 0;

/** One command from `sessionId` as the agent tools send it; answers the book after it. */
export const as = (sessionId: SessionId, command: VulnerabilityCommand) =>
  Effect.gen(function* () {
    const vulnerabilities = yield* Vulnerabilities;
    const { workspaceId, caller } = yield* vulnerabilities.agent(sessionId);

    return yield* vulnerabilities.command({
      workspaceId,
      caller,
      commandId: CommandId.make(`test-${++commands}`),
      command,
    });
  });

export const start = (sessionId: SessionId, scope = "the API") =>
  as(sessionId, VulnerabilityCommand.StartSweep({ scope }));

export const record = (sessionId: SessionId, title: string, path = "src/api/search.ts") => {
  const recorded = draft(title, "high", path);

  return as(
    sessionId,
    VulnerabilityCommand.Record({
      draft: recorded,
      fingerprints: fingerprintsOf(recorded, null),
      known: null,
    })
  );
};

export const finish = (sessionId: SessionId, noLongerFinds: ReadonlyArray<VulnerabilityId> = []) =>
  as(
    sessionId,
    VulnerabilityCommand.FinishSweep({
      coverage: new SweepCoverage({ clean: ["src/api"], notChecked: ["src/jobs"] }),
      noLongerFinds,
    })
  );

export const fix = (sessionId: SessionId, vulnerabilityId: VulnerabilityId) =>
  as(
    sessionId,
    VulnerabilityCommand.Update({
      vulnerabilityId,
      evidence: null,
      suggestedFix: null,
      fix: { commit: "0a1b2c3d", note: null },
      proposeDismissal: null,
      links: [],
    })
  );

export const SUMMARY = RiskSummaryId.make("sum-1");

export const FINDING = RiskFindingId.make("f-1");

/** A Risk Summary of HOME with one Low Finding on the change that fixes V-1. */
export const reviewed = Effect.flatMap(EventStore, (store) =>
  store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.RiskSummaryStarted.make({
          summary: new RiskSummary({
            id: SUMMARY,
            key: new RiskSummaryKey({
              repo: "github.com/acme/app",
              mergeBase: "m",
              head: "h",
              since: null,
            }),
            workspaceId: HOME,
            subject: ReviewSubject.cases.SessionTurns.make({
              sessionId: FIXER,
              firstTurnId: null,
              lastTurnId: null,
            }),
            checkoutId: null,
            status: "running",
            layers: new RiskSummaryLayers({
              rules: new LayerRun({ status: "running", note: null }),
              agent: new LayerRun({ status: "pending", note: null }),
            }),
            reviewer: null,
            cost: null,
            note: null,
            findings: [],
            startedAt: AT,
            endedAt: null,
          }),
        }),
        DomainEvent.cases.RiskFindingsRecorded.make({
          summaryId: SUMMARY,
          findings: [
            new RiskFinding({
              id: FINDING,
              identity: "id-1",
              source: "agent",
              ruleId: null,
              path: "src/api/search.ts",
              lines: new LineRange({ start: 10, end: 14, side: "new" }),
              severity: "low",
              confidence: 0.6,
              title: "Query now parameterised",
              reason: "The search term is bound, not concatenated.",
              suggestion: null,
              status: "open",
              resolution: null,
            }),
          ],
        }),
      ]),
  })
);

export const findingNow = Effect.flatMap(EventStore, (store) =>
  Effect.map(
    store.review.riskSummary(RiskSummaryRef.cases.ById.make({ summaryId: SUMMARY })),
    (summary) => summary?.findings[0]
  )
);

const BALLAST = 26;

/** Two sessions in `cwd` fill about 7.3 MiB of its book, each inside its share of it (V-402). */
export const ballast = Effect.fnUntraced(function* (
  workspaceId: WorkspaceId,
  cwd: string,
  worktreeId: WorktreeId | null = null
) {
  const store = yield* EventStore;
  const text = "\u0001".repeat(8000);

  for (const id of [SessionId.make("ballast-one"), SessionId.make("ballast-two")]) {
    yield* store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(id, workspaceId, "codex", null, { cwd, worktreeId }),
          }),
        ]),
    });
    yield* start(id);

    for (let n = 0; n < BALLAST; n += 1) {
      const heavy = {
        ...draft(`${id} ${n}`, "low", `src/${id}-${n}.ts`),
        description: text,
        attackScenario: text,
        suggestedFix: text,
      };

      yield* as(
        id,
        VulnerabilityCommand.Record({
          draft: heavy,
          fingerprints: fingerprintsOf(heavy, null),
          known: null,
        })
      );
    }

    yield* finish(id);
  }
});
