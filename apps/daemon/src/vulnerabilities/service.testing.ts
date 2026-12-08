/** A real store with Workspaces and Agent Sessions on named Harnesses and Models, for the Vulnerabilities tests. */
import {
  AgentSession,
  CommandId,
  DomainEvent,
  type HarnessKind,
  type ModelId,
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
