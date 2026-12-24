import { existsSync } from "node:fs";
import * as nodePath from "node:path";
import { basename, dirname, join, resolve } from "node:path";
import {
  type Attempt,
  type Constellation,
  ConstellationTransferError,
  PreparedWorktree,
  WorktreeRequest,
} from "@polaris/protocol";
import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { gitText, HOOKS_OFF, resolveCommit, runGitRaw } from "../git/git.ts";
import { finishingGit } from "../git/interrupt.ts";
import { gitStatus } from "../git/status.ts";
import { mergedInto } from "../git/constellationBundles.ts";
import { listWorktrees, removeRegisteredWorktree, samePath } from "../git/WorktreeTracker.ts";
import {
  worktreeComponent,
  placementBranch,
  reserveGeneratedBranch,
  type LocalBranch,
} from "./worktreeBranch.ts";
import { mergeClaim, type MergeOutcome } from "./merge.ts";
import {
  foreignCheckout,
  integrationWorktreePath,
  isIntegrationBranch,
  leadCheckout,
} from "./leadCheckout.ts";
import { shellQuote } from "../git/safeConfig/index.ts";
import { type CleanupCandidate, inspectCandidate, recheck } from "./cleanup/inspect.ts";
import type { Occupancy } from "./cleanup/occupancy.ts";
import type { CleanupResult } from "./cleanup/reports.ts";
import { frameInline } from "./delivery/framing.ts";
import { TransferStorage, decodePlacement, encodePlacement } from "./transfers/storage.ts";

const RequestJson = Schema.fromJsonString(WorktreeRequest);

const requestJson = Schema.encodeSync(RequestJson);

const readRequest = Schema.decodeUnknownSync(RequestJson);

export const transferError = (code: string, message: string, retryable = false) =>
  new ConstellationTransferError({ code, message, retryable });

/** Mostly writes (worktrees, refs, bundles): an interrupt lets git finish first. */
export const gitOperation = <A>(f: () => Promise<A>) =>
  finishingGit({
    try: f,
    catch: (cause) =>
      cause instanceof ConstellationTransferError
        ? cause
        : transferError("E-GIT", cause instanceof Error ? cause.message : String(cause), true),
  });

const repairBranch = (branch: string, head: string) => {
  const name = /^[A-Za-z0-9/_.-]+$/.test(branch) ? branch : shellQuote(branch);

  return `In the intended worker worktree, preserve any uncommitted work and commits on the assigned branch first. Then run git checkout -B ${name} ${head} and retry.`;
};

const reservedIntegration = (root: string, path: string) => {
  const id = basename(dirname(path));

  return /^[A-Za-z0-9_-]+$/.test(id) && samePath(path, integrationWorktreePath(root, id));
};

const taskDirectory = (id: string) =>
  id.toLowerCase() === "integration" ? `@${id}-task` : worktreeComponent(id);

/** One native path per worktree, so a retry naming the prepared path keeps its identity. */
export const requestPath = (request: WorktreeRequest, paths: typeof nodePath.win32 = nodePath) =>
  request.worktree === null
    ? paths.join(
        `${paths.resolve(request.repoPath)}.worktrees`,
        worktreeComponent(request.constellationId),
        taskDirectory(request.task.id)
      )
    : paths.resolve(request.repoPath, request.worktree);

const otherTask = (request: WorktreeRequest, prior: string) => {
  const old = readRequest(prior);

  return old.constellationId !== request.constellationId || old.task.id !== request.task.id;
};

const calculate = async (request: WorktreeRequest, hideTitle = false) => {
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

  const worktree = requestPath(request);
  const worktrees = await listWorktrees(repoPath);
  const registered = worktrees.find((w) => samePath(w.path, worktree));

  const root = worktrees[0]?.path ?? repoPath;

  if (samePath(dirname(registered?.path ?? worktree), join(`${root}.worktrees`, ".inspection")))
    throw new ConstellationTransferError({
      code: "E-GIT",
      message: "That worktree is reserved for a Constellation Inspection",
      retryable: false,
      fix: "Dispatch to a different worktree; the Inspection checkout is pinned to a Claim.",
    });

  if (
    reservedIntegration(root, registered?.path ?? worktree) ||
    isIntegrationBranch(request.branch ?? registered?.branch ?? "")
  )
    throw new ConstellationTransferError({
      code: "E-GIT",
      message: "That worktree is reserved for Constellation integration",
      retryable: false,
      fix: "Omit the worker's worktree to have Polaris create a separate one.",
    });

  const branch = placementBranch(request, registered?.branch, hideTitle);

  await gitText(repoPath, ["check-ref-format", "--branch", branch]);

  if (registered !== undefined && registered.branch !== branch)
    throw new ConstellationTransferError({
      code: "E-GIT",
      message: "The existing worktree uses a different branch",
      retryable: false,
      fix: repairBranch(branch, registered.head || base),
    });

  if (registered === undefined && existsSync(worktree))
    throw new Error("The worktree path already holds an unregistered directory");

  const prepared = PreparedWorktree.make({
    repoPath,
    worktree,
    branch,
    base,
    managed: registered === undefined && request.worktree === null,
    managedBranch:
      request.branch === null && (await resolveCommit(repoPath, `refs/heads/${branch}`)) === null,
  });

  return {
    prepared,
    absent: registered === undefined,
    generated: registered === undefined && prepared.managedBranch,
  };
};

const cleanAtBase = (status: Awaited<ReturnType<typeof gitStatus>>, branch: string, base: string) =>
  status.branch === branch && status.head === base && status.entries.length === 0;

/** File names are a worker's own text: quoted and cut short, never read as Polaris's (V-502). */
const quotedPath = (path: string) =>
  frameInline(path.length > 120 ? `${path.slice(0, 119)}…` : path);

/** Why a worktree stays where it is, or null when a fast-forward to `base` loses nothing. */
const alignBlock = async (
  status: Awaited<ReturnType<typeof gitStatus>>,
  { worktree, base, managed, branch }: PreparedWorktree
) => {
  if (status.head === null || status.branch !== branch) return `it is no longer on ${branch}`;

  if (status.entries.length > 0) {
    const paths = status.entries.map((e) => e.path);
    const more = paths.length > 5 ? ` and ${paths.length - 5} more` : "";

    return `it has uncommitted changes (${paths.slice(0, 5).map(quotedPath).join(", ")}${more})`;
  }

  if (!(await mergedInto(worktree, status.head, base))) return "it has commits that base lacks";

  return managed ? null : "Polaris didn't create it, so doesn't move it";
};

const alignToBase = async (prepared: PreparedWorktree) => {
  const { repoPath, worktree, base, branch } = prepared;
  const foreign = await foreignCheckout(repoPath, worktree);

  if (foreign !== null) throw foreign;
  const status = await gitStatus(worktree);

  if (cleanAtBase(status, branch, base)) return;

  const blocked = await alignBlock(status, prepared);

  if (blocked === null) {
    const result = await runGitRaw(worktree, [
      ...HOOKS_OFF,
      "merge",
      "--ff-only",
      "--no-edit",
      "--no-overwrite-ignore",
      base,
    ]);

    if (result.code === 0 && cleanAtBase(await gitStatus(worktree), branch, base)) return;
  }

  throw new ConstellationTransferError({
    code: "E-WORKTREE-BASE",
    message: `The worktree at ${worktree} cannot move safely to the base ${base}: ${blocked ?? "git could not fast-forward it without overwriting local files"}`,
    retryable: false,
    fix: `Retry with a new worktree path and a new branch at ${base}, or preserve any local files (including ignored files) before aligning the existing branch yourself. Polaris did not reset it.`,
  });
};

const ensure = async (prepared: PreparedWorktree, explicitBase: boolean) => {
  const registered = (await listWorktrees(prepared.repoPath)).find((w) =>
    samePath(w.path, prepared.worktree)
  );

  if (registered !== undefined) {
    if (registered.branch !== prepared.branch || !existsSync(prepared.worktree))
      throw new Error("The prepared worktree changed or was deleted");

    if (explicitBase) await alignToBase(prepared);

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

  if (explicitBase && existing !== null) await alignToBase(prepared);
};

const reservePlacement = Effect.fnUntraced(function* (
  storage: TransferStorage["Service"],
  key: string,
  request: WorktreeRequest,
  calculated: PreparedWorktree,
  absent: boolean
) {
  const same = (yield* storage.placements).filter(
    (p) =>
      samePath(p.prepared.worktree, calculated.worktree) && p.prepared.branch === calculated.branch
  );

  // A removed placement's record ends with it (V-9), unless Polaris makes its worktree again here.
  const previous =
    same.find((p) => !p.removed) ??
    (absent ? same.find((p) => p.prepared.managed && !otherTask(request, p.request)) : undefined);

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
    key,
    encodePlacement({ request: requestJson(request), prepared, removed: false })
  );

  return prepared;
});

export type { CleanupResult } from "./cleanup/reports.ts";

export class ConstellationWorktrees extends Context.Service<
  ConstellationWorktrees,
  {
    readonly prepare: (
      request: WorktreeRequest,
      local?: LocalBranch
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
        prepare: (request, local) =>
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

                if (!previous.removed)
                  yield* gitOperation(() => ensure(previous.prepared, request.exactBase ?? false));

                return previous.prepared;
              }

              const placements = yield* storage.placements;
              const path = requestPath(request);

              if (
                request.exactBase &&
                placements.some(
                  (p) =>
                    !p.removed &&
                    samePath(p.prepared.worktree, path) &&
                    otherTask(request, p.request)
                )
              )
                return yield* new ConstellationTransferError({
                  code: "E-WORKTREE-BASE",
                  message: `The worktree at ${path} belongs to another Task`,
                  retryable: false,
                  fix: "Dispatch this Task with its own worktree and branch at the requested base.",
                });

              const {
                prepared: ordinary,
                absent,
                generated,
              } = yield* gitOperation(() => calculate(request));

              const reserve = (p: PreparedWorktree) =>
                reservePlacement(storage, request.key, request, p, absent);

              const prepared = yield* local !== undefined && generated
                ? reserveGeneratedBranch(
                    local,
                    ordinary,
                    gitOperation(async () => (await calculate(request, true)).prepared),
                    reserve
                  )
                : reserve(ordinary);

              yield* gitOperation(() => ensure(prepared, request.exactBase ?? false));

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

/**
 * What a failed removal left (ENG-1267): git drops its registration before it deletes files, so the
 * worktree may be gone from git with files left on disk. Still registered, or moved, it is kept.
 */
const afterFailedRemoval = async (
  candidate: CleanupCandidate,
  path: string,
  failure: string
): Promise<CleanupResult> => {
  const { repoPath, branch } = candidate.prepared;

  if ((await listWorktrees(repoPath)).some((w) => w.path === path || w.branch === branch))
    return kept(candidate, failure);

  return {
    ...kept(candidate, failure),
    removed: true,
    reason: existsSync(path)
      ? `Git no longer lists it, but files are left there; delete the directory. ${failure}`
      : null,
  };
};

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
    Effect.as<CleanupResult>({
      taskId: candidate.attempt.taskId,
      worktree: candidate.prepared.worktree,
      removed: true,
      reason: null,
    }),
    Effect.catchTag("ConstellationTransferError", (error) => {
      const failure = `The removal failed: ${error.message}`;

      return gitOperation(() => afterFailedRemoval(candidate, first.entry.path, failure)).pipe(
        Effect.orElseSucceed(() => kept(candidate, failure))
      );
    }),
    Effect.tap((result) =>
      result.removed ? (onRemoved?.(candidate) ?? Effect.void) : Effect.void
    ),
    Effect.uninterruptible
  );
});
