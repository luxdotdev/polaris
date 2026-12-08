import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  type Attempt,
  type Constellation,
  ConstellationTransferError,
  PreparedWorktree,
  WorktreeRequest,
} from "@polaris/protocol";
import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { gitText, HOOKS_OFF, resolveCommit } from "../git/git.ts";
import { finishingGit } from "../git/interrupt.ts";
import { gitStatus } from "../git/status.ts";
import { listWorktrees, removeRegisteredWorktree, samePath } from "../git/WorktreeTracker.ts";
import { mergeClaim, type MergeOutcome } from "./merge.ts";
import { leadCheckout } from "./leadCheckout.ts";
import { type CleanupCandidate, inspectCandidate, recheck } from "./cleanup/inspect.ts";
import type { Occupancy } from "./cleanup/occupancy.ts";
import type { CleanupResult } from "./cleanup/reports.ts";
import { TransferStorage, decodePlacement, encodePlacement } from "./transfers/storage.ts";

const requestJson = Schema.encodeSync(Schema.fromJsonString(WorktreeRequest));

export const transferError = (code: string, message: string, retryable = false) =>
  new ConstellationTransferError({ code, message, retryable });

/** Mostly writes (worktrees, refs, bundles): an interrupt lets git finish first. */
export const gitOperation = <A>(f: () => Promise<A>) =>
  finishingGit({
    try: f,
    catch: (cause) =>
      transferError("E-GIT", cause instanceof Error ? cause.message : String(cause), true),
  });

const component = (name: string) => {
  if (!/^[a-zA-Z0-9_-]+$/.test(name))
    throw new Error(
      `${name} is not a single path component: Constellation and Task IDs may contain only letters, digits, - and _`
    );

  return name;
};

const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "task";

const calculate = async (request: WorktreeRequest): Promise<PreparedWorktree> => {
  const repoPath = resolve(request.repoPath);
  const leadPath = request.leadPath === null ? repoPath : resolve(request.leadPath);

  const common = await gitText(repoPath, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);

  const leadCommon = await gitText(leadPath, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);

  if (!samePath(common, leadCommon))
    throw new Error("The Lead checkout belongs to a different repository");
  const base = await resolveCommit(leadPath, request.base ?? "HEAD");

  if (base === null) throw new Error("The requested base is not a commit in the repository");

  const worktree =
    request.worktree === null
      ? `${repoPath}.worktrees/${component(request.constellationId)}/${component(request.task.id)}`
      : resolve(repoPath, request.worktree);

  const registered = (await listWorktrees(repoPath)).find((w) => samePath(w.path, worktree));

  const branch =
    request.branch ??
    registered?.branch ??
    `${request.branchPrefix.replace(/\/$/, "")}/${component(request.constellationId)}/${component(request.task.id)}-${slug(request.task.title)}`;

  await gitText(repoPath, ["check-ref-format", "--branch", branch]);

  if (registered !== undefined && registered.branch !== branch)
    throw new Error("The existing worktree uses a different branch");

  if (registered === undefined && existsSync(worktree))
    throw new Error("The worktree path already holds an unregistered directory");

  return PreparedWorktree.make({
    repoPath,
    worktree,
    branch,
    base,
    managed: registered === undefined && request.worktree === null,
    managedBranch:
      request.branch === null && (await resolveCommit(repoPath, `refs/heads/${branch}`)) === null,
  });
};

const ensure = async (prepared: PreparedWorktree) => {
  const registered = (await listWorktrees(prepared.repoPath)).find((w) =>
    samePath(w.path, prepared.worktree)
  );

  if (registered !== undefined) {
    if (registered.branch !== prepared.branch || !existsSync(prepared.worktree))
      throw new Error("The prepared worktree changed or was deleted");

    return;
  }

  const existing = await resolveCommit(prepared.repoPath, `refs/heads/${prepared.branch}`);
  await gitText(prepared.repoPath, [
    ...HOOKS_OFF,
    "worktree",
    "add",
    ...(existing === null
      ? ["-b", prepared.branch, prepared.worktree, prepared.base]
      : [prepared.worktree, prepared.branch]),
  ]);
};

export type { CleanupResult } from "./cleanup/reports.ts";

export class ConstellationWorktrees extends Context.Service<
  ConstellationWorktrees,
  {
    readonly prepare: (
      request: WorktreeRequest
    ) => Effect.Effect<PreparedWorktree, ConstellationTransferError>;
    /** A Gate runs in the checkout holding the lead branch (`leadCheckout.ts`). */
    readonly gate: (
      graph: Constellation,
      leadPath: string
    ) => Effect.Effect<PreparedWorktree, ConstellationTransferError>;
    readonly probeClaim: (
      attempt: Attempt
    ) => Effect.Effect<
      { dirtyPaths: ReadonlyArray<string>; branch: string; head: string },
      ConstellationTransferError
    >;
    /** Accept's merge of the claimed head into the lead branch's checkout (`merge.ts`), one at a time. */
    readonly mergeClaim: (
      graph: Constellation,
      attempt: Attempt,
      leadPath: string,
      mergedHead: string,
      /** Teammates' `Co-authored-by` lines for a merge commit's message. */
      trailers?: ReadonlyArray<string>
    ) => Effect.Effect<MergeOutcome, ConstellationTransferError>;
    /**
     * Removes each candidate that `cleanup/inspect.ts` finds removable, re-reading `occupancy` and
     * git right before `git worktree remove` (no --force, branch kept), one at a time with placements.
     */
    readonly cleanup: (
      graph: Constellation,
      leadPath: string,
      candidates: ReadonlyArray<CleanupCandidate>,
      occupancy: Effect.Effect<Occupancy>,
      mergedRef?: string,
      onRemoved?: (candidate: CleanupCandidate) => Effect.Effect<void>
    ) => Effect.Effect<ReadonlyArray<CleanupResult>, ConstellationTransferError>;
  }
>()("polaris/constellation/Worktrees") {
  static readonly layer = Layer.effect(
    ConstellationWorktrees,
    Effect.gen(function* () {
      const storage = yield* TransferStorage;
      const serial = yield* Semaphore.make(1);

      return ConstellationWorktrees.of({
        prepare: (request) =>
          serial.withPermits(1)(
            Effect.gen(function* () {
              const encoded = requestJson(request);
              const cached = yield* storage.get("placements", request.key);

              if (cached !== null) {
                const previous = decodePlacement(cached);

                if (previous.request !== encoded)
                  return yield* transferError(
                    "E-IDEMPOTENCY",
                    "The placement ID already names another request"
                  );

                if (!previous.removed) yield* gitOperation(() => ensure(previous.prepared));

                return previous.prepared;
              }

              const calculated = yield* gitOperation(() => calculate(request));

              // A removed placement's record ends with it: a new one starts its own (V-9).
              const previous = (yield* storage.placements).find(
                (p) =>
                  !p.removed &&
                  samePath(p.prepared.worktree, calculated.worktree) &&
                  p.prepared.branch === calculated.branch
              );

              const prepared =
                previous === undefined
                  ? calculated
                  : PreparedWorktree.make({
                      repoPath: calculated.repoPath,
                      worktree: calculated.worktree,
                      branch: calculated.branch,
                      base: calculated.base,
                      managed: previous.prepared.managed,
                      managedBranch: previous.prepared.managedBranch,
                    });

              yield* storage.put(
                "placements",
                request.key,
                encodePlacement({ request: encoded, prepared, removed: false })
              );
              yield* gitOperation(() => ensure(prepared));

              return prepared;
            })
          ),
        gate: (graph, leadPath) =>
          serial.withPermits(1)(
            Effect.gen(function* () {
              const checkout = yield* gitOperation(() => leadCheckout(graph, leadPath));

              if (checkout instanceof ConstellationTransferError) return yield* checkout;

              return yield* gitOperation(() => gateWorktree(leadPath, checkout));
            })
          ),
        probeClaim: (attempt) =>
          gitOperation(async () => {
            const status = await gitStatus(attempt.worktree);

            const branchHead = await resolveCommit(
              attempt.worktree,
              `refs/heads/${attempt.branch}`
            );

            if (
              status.head === null ||
              branchHead !== status.head ||
              status.branch !== attempt.branch
            )
              throw new Error("The worker HEAD is not on its assigned branch");

            return {
              dirtyPaths: status.entries.map((e) => e.path),
              branch: status.branch,
              head: status.head,
            };
          }),
        mergeClaim: (graph, attempt, leadPath, mergedHead, trailers) =>
          serial.withPermits(1)(
            Effect.gen(function* () {
              const checkout = yield* gitOperation(() => leadCheckout(graph, leadPath));

              if (checkout instanceof ConstellationTransferError) return yield* checkout;

              return yield* mergeClaim(graph, attempt, checkout, mergedHead, trailers);
            })
          ),
        cleanup: (graph, leadPath, candidates, occupancy, mergedRef = "HEAD", onRemoved) =>
          serial.withPermits(1)(
            Effect.gen(function* () {
              const removed: Array<CleanupResult> = [];

              for (const candidate of candidates)
                removed.push(
                  yield* cleanOne(graph, leadPath, candidate, occupancy, mergedRef, onRemoved).pipe(
                    Effect.catchTag("ConstellationTransferError", (error) =>
                      Effect.succeed(kept(candidate, `The cleanup check failed: ${error.message}`))
                    )
                  )
                );

              for (const result of removed) {
                if (!result.removed) continue;

                for (const placement of yield* storage.placements) {
                  if (!samePath(placement.prepared.worktree, result.worktree)) continue;

                  const request = Schema.decodeUnknownSync(Schema.fromJsonString(WorktreeRequest))(
                    placement.request
                  );

                  yield* storage.put(
                    "placements",
                    request.key,
                    encodePlacement({ ...placement, removed: true })
                  );
                }
              }

              return removed;
            })
          ),
      });
    })
  );
}

/** The Gate's placement: the lead branch's checkout, as it stands. */
const gateWorktree = async (repoPath: string, checkout: string) => {
  const status = await gitStatus(checkout);

  if (status.branch === null || status.head === null)
    throw new Error("The Gate requires the lead branch checked out");

  if (
    !samePath(
      await gitText(repoPath, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      await gitText(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
    )
  )
    throw new Error("The Lead checkout belongs to another repository");

  return PreparedWorktree.make({
    repoPath,
    worktree: checkout,
    branch: status.branch,
    base: status.head,
    managed: false,
    managedBranch: false,
  });
};

const kept = (candidate: CleanupCandidate, reason: string): CleanupResult => ({
  taskId: candidate.attempt.taskId,
  worktree: candidate.prepared.worktree,
  removed: false,
  reason,
});

/** One candidate: inspect, re-read who is in it, re-check git, then remove (ENG-1250). */
const cleanOne = Effect.fnUntraced(function* (
  graph: Constellation,
  leadPath: string,
  candidate: CleanupCandidate,
  occupancy: Effect.Effect<Occupancy>,
  mergedRef: string,
  onRemoved?: (candidate: CleanupCandidate) => Effect.Effect<void>
) {
  const before = yield* occupancy;
  const input = { ...candidate, graph, leadPath, mergedRef, hostId: before.hostId };
  const busy = before.occupied(candidate.prepared.worktree);

  if (busy !== null) return kept(candidate, busy);

  const first = yield* gitOperation(() => inspectCandidate(input));

  if (first.kept !== null) return kept(candidate, first.kept);

  // A Turn or an Attempt may have started while git ran: read the model again.
  const now = (yield* occupancy).occupied(candidate.prepared.worktree);

  if (now !== null) return kept(candidate, now);

  const again = yield* gitOperation(() => recheck(input, first));

  if (again !== null) return kept(candidate, again);

  // V-6: the last model read, after git's re-check and right before removal.
  const last = (yield* occupancy).occupied(candidate.prepared.worktree);

  if (last !== null) return kept(candidate, last);

  return yield* gitOperation(() =>
    removeRegisteredWorktree({
      repoPath: candidate.prepared.repoPath,
      path: first.entry.path,
      branch: candidate.prepared.branch,
      head: first.head,
      aliases: [candidate.prepared.worktree, candidate.attempt.worktree],
    })
  ).pipe(
    Effect.tap(() => onRemoved?.(candidate) ?? Effect.void),
    Effect.uninterruptible,
    Effect.as<CleanupResult>({
      taskId: candidate.attempt.taskId,
      worktree: candidate.prepared.worktree,
      removed: true,
      reason: null,
    }),
    Effect.catchTag("ConstellationTransferError", (error) =>
      Effect.succeed(kept(candidate, `The removal failed: ${error.message}`))
    )
  );
});
