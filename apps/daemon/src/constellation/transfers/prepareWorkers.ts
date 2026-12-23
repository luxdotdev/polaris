import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  type PermissionMode,
  type Attempt,
  type CommandId,
  type ConstellationCommand,
  type Constellation,
  type ConstellationRejected,
  type PreparedWorktree,
  type TaskDefinition,
  type WorktreeSetup,
  ConstellationTransferError,
  WorkerPlacement,
  RemotePlacementRequest,
  WorktreeRequest,
} from "@polaris/protocol";
import { Effect, Option, Predicate } from "effect";
import type { ReadModel } from "../../store/model.ts";
import { ConstellationWorktrees, gitOperation } from "../worktrees.ts";
import type { LocalBranch } from "../worktreeBranch.ts";
import { isParent } from "../parents.ts";
import { workerMode } from "../permissionCeiling.ts";
import { latestAttempt, projectTask } from "../projections.ts";
import { finding, refusal } from "../decision.ts";
import { expandPaired, pairOf, sharedPlacements } from "../sweeps/index.ts";
import { checkPairQuotas } from "../liveness/quota.ts";
import { countLoop, startsRound } from "../loop/model.ts";
import { RemotePlacements } from "./placements.ts";
import { mergedInto } from "../../git/constellationBundles.ts";
import { resolveCommit } from "../../git/git.ts";
import { leadRef, verifiedLeadPath } from "../leadCheckout.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";

export interface WorkerPreparation {
  readonly key: string;
  readonly worktreeSetup?: WorktreeSetup | null;
  readonly forceSetup?: boolean;
  readonly graph: Constellation;
  readonly task: TaskDefinition;
  readonly placement: WorkerPlacement;
  readonly worktree: PreparedWorktree;
  readonly previous: Attempt | null;
  /** The ceiling when the Lead's Session lives on another Host. */
  readonly leadPermissionMode?: PermissionMode | null;
}

export interface WorkerPreparationHooks<R> {
  readonly localBranchPrivacy?: LocalBranch["privacy"];
  readonly defaultWorker: (graph: Constellation, task: TaskDefinition) => WorkerPlacement;
  /** L allocates/restores the Session and supplies selection/cause; this never submits a Turn. */
  readonly prepareSession: (
    input: WorkerPreparation
  ) => Effect.Effect<Attempt, ConstellationRejected, R>;
}

const requests = (command: ConstellationCommand, record: ConstellationRecord) => {
  if (Predicate.isTagged(command, "Dispatch"))
    return command.tasks.length > 0
      ? expandPaired(record, command.tasks)
      : record.graph.tasks
          .filter(
            (task) =>
              !isParent(record.graph, task.id) && projectTask(record, task).state === "ready"
          )
          .map((t) => ({ taskId: t.id, worker: command.defaultWorker }));

  if (Predicate.isTagged(command, "Review") && Predicate.isTagged(command.action, "SendBack")) {
    const attempt = record.graph.attempts.find((a) => a.id === command.attemptId);

    return attempt === undefined ? [] : [{ taskId: attempt.taskId, worker: command.action.worker }];
  }

  return [];
};

interface PlacementInput {
  readonly key: string;
  readonly worktreeSetup?: WorktreeSetup | null;
  readonly forceSetup?: boolean;
  readonly graph: Constellation;
  readonly task: TaskDefinition;
  readonly placement: WorkerPlacement;
  readonly previous: Attempt | null;
  readonly leadPath: string;
  readonly model: ReadModel;
}

/** An agent's dispatch or review reads this as readily as the Desktop App does. */
const fixFor = (input: PlacementInput, code: string) =>
  code === "E-IDEMPOTENCY"
    ? `Read status for ${input.task.id}. If it has no running Attempt, dispatch it again with a new requestId (or none); reuse a requestId only to retry identical input.`
    : "Reconnect the Desktop App, verify the placement and retry with the same command ID.";

const fail = (input: PlacementInput, code: string, message: string, fix = fixFor(input, code)) =>
  refusal(input.model.constellations.get(input.graph.id), [finding(code, message, fix)]);

const transferFailure =
  (input: PlacementInput) => (error: import("@polaris/protocol").ConstellationTransferError) =>
    fail(input, error.code, error.message, error.fix ?? undefined);

const remotePlacement = (
  input: PlacementInput
): Extract<WorkerPlacement, { _tag: "New" }> | null => {
  if (Predicate.isTagged(input.placement, "New"))
    return input.placement.hostId === input.graph.hostId ? null : input.placement;

  if (
    input.previous?.sessionId === input.placement.sessionId &&
    input.previous.hostId !== input.graph.hostId
  )
    return WorkerPlacement.cases.New.make({ hostId: input.previous.hostId });

  return null;
};

const prepareRemote = Effect.fnUntraced(function* (
  input: PlacementInput,
  worker: Extract<WorkerPlacement, { _tag: "New" }>,
  baseHead: string,
  exactBase: boolean
) {
  const keep = input.previous !== null && input.previous.hostId === worker.hostId;
  const remote = yield* RemotePlacements;

  return yield* remote
    .request(
      RemotePlacementRequest.make({
        id: input.key,
        graph: input.graph,
        task: input.task,
        baseHead,
        worktreeSetup: input.worktreeSetup ?? null,
        forceSetup: input.forceSetup ?? false,
        worker: WorkerPlacement.cases.New.make({
          ...worker,
          base: exactBase ? baseHead : null,
          worktree: worker.worktree ?? (keep ? input.previous.worktree : null),
          branch: worker.branch ?? (keep ? input.previous.branch : null),
        }),
        sessionId: Predicate.isTagged(input.placement, "Existing")
          ? input.placement.sessionId
          : null,
        previous: input.previous,
        // An older remote Daemon can't decode plan; supervised is the same ceiling.
        leadPermissionMode: Option.match(
          Option.fromNullishOr(input.model.sessions.get(input.graph.leadSessionId)),
          { onNone: () => null, onSome: (lead) => workerMode(lead.session.permissionMode) }
        ),
      })
    )
    .pipe(Effect.mapError(transferFailure(input)));
});

/** The final Task closes over the integrated work, so a checkout named for it must hold that work. */
const refuseStaleFinal = Effect.fnUntraced(function* (
  input: PlacementInput,
  checkout: string | null | undefined,
  base: string
) {
  if (!input.task.final || input.previous !== null || checkout == null) return;
  const path = resolve(input.leadPath, checkout);

  const holds = yield* gitOperation(
    async () => !existsSync(path) || (await mergedInto(path, base, "HEAD"))
  ).pipe(Effect.mapError(transferFailure(input)));

  if (!holds)
    return yield* fail(
      input,
      "E-WORKTREE-BASE",
      `${input.task.id} is the final Task, but the checkout at ${path} lacks the integrated work at ${base}`,
      `Dispatch ${input.task.id} to a new worker without a worktree, or merge ${base} into that checkout first. Polaris did not move it.`
    );
});

const prepareLocal = Effect.fnUntraced(function* <R>(
  input: PlacementInput,
  base: string,
  exactBase: boolean,
  hooks: WorkerPreparationHooks<R>
) {
  const placement = input.placement;

  const path = Predicate.isTagged(placement, "Existing")
    ? input.model.sessions.get(placement.sessionId)?.session.cwd
    : undefined;

  if (Predicate.isTagged(placement, "Existing") && path === undefined)
    return yield* fail(input, "E-SESSION", "The existing Session is unavailable on this Host");
  const previous = input.previous?.hostId === input.graph.hostId ? input.previous : null;
  const named = path ?? (Predicate.isTagged(placement, "New") ? placement.worktree : null);
  yield* refuseStaleFinal(input, named, base);
  const trees = yield* ConstellationWorktrees;

  const worktree = yield* trees
    .prepare(
      WorktreeRequest.make({
        key: input.key,
        constellationId: input.graph.id,
        task: input.task,
        repoPath: input.leadPath,
        leadPath: input.leadPath,
        branchPrefix: input.graph.settings.branchPrefix ?? "polaris",
        base,
        exactBase: exactBase ? true : undefined,
        worktree: named ?? previous?.worktree ?? null,
        branch: Predicate.isTagged(placement, "New")
          ? (placement.branch ?? previous?.branch ?? null)
          : null,
      }),
      hooks.localBranchPrivacy === undefined
        ? undefined
        : {
            privacy: hooks.localBranchPrivacy,
            titleSources: input.model.constellations
              .get(input.graph.id)
              ?.taskSources.get(input.task.id)
              ?.get(input.task.title),
          }
    )
    .pipe(Effect.mapError(transferFailure(input)));

  return yield* hooks.prepareSession({ ...input, worktree });
});

const prepareOne = Effect.fnUntraced(function* <R>(
  input: PlacementInput,
  hooks: WorkerPreparationHooks<R>
) {
  const trees = yield* ConstellationWorktrees;

  if (input.task.kind === "gate") {
    const worktree = yield* trees
      .gate(input.graph, input.leadPath)
      .pipe(Effect.mapError(transferFailure(input)));

    return yield* hooks.prepareSession({ ...input, worktree });
  }

  const worker = remotePlacement(input);

  // A Sweep is recorded in the store of the Host that holds its session (ENG-1098).
  if (worker !== null && pairOf(input.task) !== null)
    return yield* refusal(input.model.constellations.get(input.graph.id), [
      finding(
        "E-SWEEP-HOST",
        `${input.task.id} sweeps into this Host's Vulnerabilities, which a worker on another Host can't record into yet`,
        `Dispatch ${input.task.id} to this Host.`
      ),
    ]);

  const counted = worker === null ? undefined : countLoop(input.graph, input.task.id);

  // The Loop's check counts this Host's Vulnerabilities only, so a Sweep elsewhere would be missed.
  if (counted !== undefined)
    return yield* fail(
      input,
      "E-LOOP-HOST",
      `${input.task.id} is under Loop ${counted.taskId}, which counts this Host's Vulnerabilities; what a worker on another Host records wouldn't be counted`,
      `Dispatch ${input.task.id} to this Host.`
    );

  const base = Predicate.isTagged(input.placement, "New") ? input.placement.base : null;

  const baseHead = yield* gitOperation(() =>
    resolveCommit(input.leadPath, base ?? leadRef(input.graph))
  ).pipe(Effect.mapError(transferFailure(input)));

  if (baseHead === null) return yield* fail(input, "E-BASE", "The requested base is unavailable");

  // A new Round checks the work as it now stands, never the last Round's head (ENG-1634).
  const exactBase = base != null || startsRound(input.graph, input.task.id, input.previous);

  return yield* worker === null
    ? prepareLocal(input, baseHead, exactBase, hooks)
    : prepareRemote(input, worker, baseHead, exactBase);
});

/** The Lead's checkout to base new work on, checked against its repository before any worktree. */
const verifiedCheckout = Effect.fnUntraced(function* (
  record: ConstellationRecord,
  sessionCwd: string
) {
  const refuse = (e: ConstellationTransferError) =>
    refusal(record, [finding(e.code, e.message, e.fix ?? "Check the Lead's repository.")]);

  const path = yield* gitOperation(() => verifiedLeadPath(record.graph, sessionCwd)).pipe(
    Effect.mapError(refuse)
  );

  if (path instanceof ConstellationTransferError) return yield* refuse(path);

  return path ?? sessionCwd;
});

/** Inject into Runtime.prepare; remote allocation waits for the Client, then E revalidates under commit. */
export const prepareWorkerAttempts = Effect.fnUntraced(function* <R>(
  command: ConstellationCommand,
  model: ReadModel,
  commandId: CommandId,
  hooks: WorkerPreparationHooks<R>
) {
  const record = model.constellations.get(command.constellationId);

  if (record === undefined) return [];
  const graph = record.graph;

  const forceSetup =
    Predicate.isTagged(command, "Review") &&
    Predicate.isTagged(command.action, "SendBack") &&
    command.action.mergeConflictBase !== null;

  const sessionCwd = model.sessions.get(graph.leadSessionId)?.session.cwd;

  if (sessionCwd === undefined)
    return yield* refusal(record, [
      finding("E-LEAD", "The Lead checkout is unavailable", "Restore the Lead Session."),
    ]);
  const attempts: Array<Attempt> = [];

  // Refused before any worktree is prepared: a shared one would be checked out under a pair.
  const shared = Predicate.isTagged(command, "Dispatch")
    ? sharedPlacements(record, command.tasks)
    : [];

  if (shared.length > 0) return yield* refusal(record, shared);
  const wanted = requests(command, record);

  if (wanted.length === 0) return attempts;
  yield* checkPairQuotas(
    record,
    wanted.map(({ taskId, worker }) => ({
      task: graph.tasks.find((t) => t.id === taskId),
      existing: Predicate.isTagged(worker, "Existing")
        ? model.sessions.get(worker.sessionId)?.session
        : undefined,
    }))
  );
  const leadPath = yield* verifiedCheckout(record, sessionCwd);

  for (const request of wanted) {
    const task = graph.tasks.find((t) => t.id === request.taskId);

    if (task === undefined) continue;
    attempts.push(
      yield* prepareOne(
        {
          key: `${commandId}:${task.id}`,
          forceSetup,
          worktreeSetup: model.workspaces.get(graph.workspaceId)?.worktreeSetup ?? null,
          graph,
          task,
          leadPath,
          model,
          placement: request.worker ?? hooks.defaultWorker(graph, task),
          previous: latestAttempt(graph, task.id) ?? null,
        },
        hooks
      )
    );
  }

  return attempts;
});
