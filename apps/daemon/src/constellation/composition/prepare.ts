import { basename } from "node:path";
import {
  AgentSession,
  Attempt,
  AttemptCause,
  AttemptId,
  CommandId,
  type Constellation,
  DomainEvent,
  SessionId,
  Starter,
  Workspace,
  type HarnessKind,
  type HostId,
  type PermissionMode,
  type TaskDefinition,
} from "@polaris/protocol";
import { pickCelestial } from "../../store/celestial.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import type { ReadModel } from "../../store/model.ts";
import { Effect, Predicate } from "effect";
import { decideSession } from "../../engine/session.ts";
import { takesTurn } from "../../engine/session.turns.ts";
import { selectWorker } from "../../harness/constellation/index.ts";
import { EventStore } from "../../store/EventStore.ts";
import { HarnessRegistry } from "../../services.ts";
import { constellationRoleFinding, finding, refusal } from "../decision.ts";
import { exceedsCeiling, fxWorkerModeFinding, workerMode } from "../permissionCeiling.ts";
import { daybreakFinding, normalizedPick, pairLabel, sameSelection } from "../daybreak.ts";
import { pairSelection } from "../sweeps/index.ts";
import { WorktreeSetupService } from "../setup/index.ts";
import { startupSetupIntent } from "./startupSetup.ts";
import { integrationBranch } from "../leadCheckout.ts";
import type { WorkerPreparation } from "../transfers/prepareWorkers.ts";

export const BUILT_IN = { harness: "codex", model: null, effort: null } as const;

/** The Constellation's default selection for a Task's group (ui and design, or backend). */
export const taskDefaults = (graph: Constellation, task: TaskDefinition) =>
  task.group === "ui" || task.group === "design"
    ? (graph.settings.ui ?? graph.settings.defaults)
    : (graph.settings.backend ?? graph.settings.defaults);

/** Check the Lead's ceiling before preparing a Session or Attempt. */
const withinCeiling = (
  model: ReadModel,
  input: WorkerPreparation,
  harness: HarnessKind,
  existing: AgentSession | undefined,
  ceiling: PermissionMode | null
) => {
  const record = model.constellations.get(input.graph.id);

  const unsupported = fxWorkerModeFinding(harness, ceiling);

  if (unsupported !== null) return Effect.fail(refusal(record, [unsupported]));

  return existing === undefined ||
    ceiling === null ||
    !exceedsCeiling(existing.permissionMode, ceiling)
    ? Effect.void
    : Effect.fail(
        refusal(record, [
          finding(
            "E-PERMISSION-CEILING",
            `Session ${existing.id} runs ${existing.permissionMode}, broader than the Lead's ${ceiling}`,
            `Lower that Session's permission mode to ${ceiling} or narrower, or dispatch to a new Session.`
          ),
        ])
      );
};

/** Check role support before validating the mode the Lead passes down. */
const validateWorkerHarness = Effect.fnUntraced(function* (
  session: AgentSession,
  record: ConstellationRecord | undefined
) {
  const registry = yield* HarnessRegistry;

  const driver = yield* registry
    .get(session.harness)
    .pipe(
      Effect.mapError((error) =>
        refusal(record, [
          finding("E-HARNESS", error.message, "Choose an available harness and retry dispatch."),
        ])
      )
    );

  const unsupported = constellationRoleFinding(session.harness, "Worker", driver.capabilities);

  if (unsupported !== null) return yield* refusal(record, [unsupported]);

  yield* (driver.validatePermissionMode?.(session) ?? Effect.void).pipe(
    Effect.mapError((error) =>
      refusal(record, [
        finding(
          "E-HARNESS-PERMISSIONS",
          error.message,
          error.timedOut === true
            ? "Retry the same dispatch. This host may be under heavy load: if it times out again, wait for running work to finish first."
            : "Pick a permission mode and model this harness supports for the lead, or another harness, then retry dispatch."
        ),
      ])
    )
  );
});

// Local assignment text is admitted with the first Turn, not while provisioning.
const provisionedTitle = (input: WorkerPreparation, hostId: HostId) =>
  hostId === input.graph.hostId ? input.task.id : `${input.task.id} · ${input.task.title}`;

/** Provision only the Session; the committed Attempt's acquired startup hook owns its first Turn. */
const existingSessionRefusal = (session: AgentSession | undefined) => {
  if (session?.subagent !== undefined)
    return finding(
      "E-SESSION",
      "A Polaris Subagent cannot join a Constellation",
      "Choose an independent Agent Session."
    );

  if (session?.state === "archived")
    return finding("E-SESSION", "The selected Session is archived", "Choose an active Session.");

  return null;
};

export const prepareSession = Effect.fn("Constellation.prepareSession")(function* (
  input: WorkerPreparation,
  hostId: HostId
) {
  const store = yield* EventStore;
  const at = new Date().toISOString();
  const model = yield* store.model;
  const lead = model.sessions.get(input.graph.leadSessionId)?.session;

  const sessionId =
    input.task.kind === "gate"
      ? input.graph.leadSessionId
      : Predicate.isTagged(input.placement, "Existing")
        ? input.placement.sessionId
        : SessionId.make(`${input.key}:worker`);

  const existing = model.sessions.get(sessionId)?.session;

  const pair = pairSelection(input.task);

  const selection = selectWorker(
    pair ?? (Predicate.isTagged(input.placement, "New") ? input.placement.selection : null),
    input.task.suggested,
    taskDefaults(input.graph, input.task),
    existing ?? lead ?? BUILT_IN
  );

  const refusalForSession =
    existingSessionRefusal(existing) ?? daybreakFinding(existing ?? selection);

  if (refusalForSession !== null)
    return yield* refusal(model.constellations.get(input.graph.id), [refusalForSession]);

  if (pair !== null && existing !== undefined && !sameSelection(existing, pair))
    return yield* refusal(model.constellations.get(input.graph.id), [
      finding(
        "E-SWEEP-PAIR",
        `${input.task.id} sweeps on ${pairLabel(selection)}, but Session ${existing.id} runs ${pairLabel(normalizedPick(existing))}`,
        `Dispatch ${input.task.id} to a new Session, or to one already on ${pairLabel(selection)}.`
      ),
    ]);

  const ceiling = input.leadPermissionMode ?? lead?.permissionMode ?? null;

  yield* withinCeiling(model, input, (existing ?? selection).harness, existing, ceiling);

  const session =
    existing ??
    new AgentSession({
      starter: Starter.cases.AgentSession.make({ sessionId: input.graph.leadSessionId }),
      id: sessionId,
      workspaceId: input.graph.workspaceId,
      ...selection,
      cwd: input.worktree.worktree,
      worktreeId: null,
      title: provisionedTitle(input, hostId),
      state: "dormant",
      permissionMode: workerMode(ceiling),
      celestial: pickCelestial(model.sessions.values(), {
        id: sessionId,
        workspaceId: input.graph.workspaceId,
      }),
      parentSessionId: null,
      forkedFromTurnId: null,
      harnessCursor: null,
      turnCount: 0,
      contextUsage: null,
      lastError: null,
      worker: { constellationId: input.graph.id },
      createdAt: at,
      updatedAt: at,
    });

  yield* validateWorkerHarness(session, model.constellations.get(input.graph.id));

  if (existing === undefined)
    yield* store
      .commit({
        commandId: CommandId.make(`${input.key}:session`),
        decide: (current) => {
          if (current.sessions.has(sessionId)) return Effect.succeed([]);

          const workspace = current.workspaces.has(input.graph.workspaceId)
            ? []
            : [
                DomainEvent.cases.WorkspaceRegistered.make({
                  workspace: new Workspace({
                    id: input.graph.workspaceId,
                    path: input.worktree.repoPath,
                    name: basename(input.worktree.repoPath),
                    isGitRepo: true,
                    worktreeRoot: `${input.worktree.repoPath}.worktrees`,
                    hidden: false,
                    registeredAt: at,
                  }),
                }),
              ];

          return Effect.succeed([
            ...workspace,
            ...decideSession(undefined, { type: "session.fork", session }).events,
          ]);
        },
      })
      .pipe(Effect.orDie);

  // A Session mid-Turn (the Lead dispatching to itself) sets up at its Turn boundary instead.
  const deferred = sameWorktree(input, existing) || midTurn(model, existing);

  const setupNeeded =
    input.task.kind !== "gate" || input.worktree.branch === integrationBranch(input.graph.id);

  const startupSetup = setupNeeded && deferred ? yield* startupSetupIntent(input) : null;

  if (setupNeeded && !deferred) {
    const setup = yield* (yield* WorktreeSetupService)
      .run(
        sessionId,
        input.key,
        input.worktree.worktree,
        input.worktreeSetup ?? null,
        input.graph.id,
        input.task.id
      )
      .pipe(
        Effect.catchTags({
          CommandRejected: (error) =>
            Effect.fail(
              refusal(model.constellations.get(input.graph.id), [
                finding(
                  "E-SESSION-BUSY",
                  error.reason,
                  "Wait for the selected Session’s Turn to end before setting up its worktree, then retry."
                ),
              ])
            ),
        })
      );

    if (setup?.status === "failed")
      return yield* refusal(model.constellations.get(input.graph.id), [
        finding(
          "E-SETUP",
          `Worktree setup failed: ${setup.command}`,
          `Open ${sessionId}, fix setup and dispatch again.`
        ),
      ]);
  }

  return new Attempt({
    id: AttemptId.make(`${input.key}:attempt`),
    taskId: input.task.id,
    revision: 0,
    cause:
      input.previous === null
        ? AttemptCause.cases.Initial.make({})
        : AttemptCause.cases.Followup.make({ ref: input.previous.id }),
    by: input.graph.leadSessionId,
    sessionId,
    hostId,
    workerHarness: session.harness,
    worktree: input.worktree.worktree,
    branch: input.worktree.branch,
    base: input.worktree.base,
    startupSetup,
    state: "working",
    claim: null,
    mergedHead: null,
    receipts: [],
    evidence: null,
    claimedAt: null,
    approvedByUserAt: null,
    handedUpAt: null,
    handedUpReason: null,
    nudgedAt: null,
    startedAt: new Date().toISOString(),
    endedAt: null,
  });
});

const midTurn = (model: ReadModel, session: AgentSession | undefined) => {
  const record = session === undefined ? undefined : model.sessions.get(session.id);

  return record !== undefined && !takesTurn(record);
};

const sameWorktree = (input: WorkerPreparation, session: AgentSession | undefined) =>
  session !== undefined &&
  input.previous?.sessionId === session.id &&
  input.previous.worktree === input.worktree.worktree &&
  session.cwd === input.worktree.worktree;
