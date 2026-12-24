/** Where a Loop's next Round starts its workers when the Dispatch names no base (ENG-1634). */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Attempt,
  AttemptCause,
  CommandId,
  type Constellation,
  ExitCondition,
  HostId,
  Loop,
  RemotePlacementRequest,
  SessionId,
  TaskDefinition,
  TaskId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Effect, Layer, Stream, Struct } from "effect";
import { C, CID, draft, HOST, LEAD, planned, task } from "../../engine/constellation.testing.ts";
import { gitText } from "../../git/git.ts";
import {
  commitAll,
  HEAVY_GIT_MS,
  makeRepo,
  removeTempDirSettled,
  write,
} from "../../git/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { decideSession } from "../../engine/session.ts";
import { patchSession } from "../../store/model.ts";
import { session } from "../delivery/testing.ts";
import { prepareWorkerAttempts } from "../transfers/prepareWorkers.ts";
import { RemotePlacements } from "../transfers/placements.ts";
import { decodePlacement, encodePlacement, TransferStorage } from "../transfers/storage.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { C1, L } from "./loop.testing.ts";

const AWAY = HostId.make("other-host");

const FINAL = TaskId.make("Z");

let root = "";

beforeEach(async () => {
  root = await makeRepo({ "README.md": "base\n" });
});

afterEach(async () => {
  await removeTempDirSettled(`${root}.worktrees`);
  await removeTempDirSettled(`${root}-lead`);
  await removeTempDirSettled(root);
});

const head = (cwd: string) => gitText(cwd, ["rev-parse", "HEAD"]);

/** Loop L over C1 beside a final Task, in `round`, with the Attempts so far. */
const graphAt = (round: number, attempts: ReadonlyArray<Attempt>): Constellation => {
  const { graph } = planned([
    new TaskDefinition({
      id: L,
      title: "L",
      brief: "",
      kind: "task",
      loop: { until: ExitCondition.cases.Checks.make({}), cap: 5 },
    }),
    new TaskDefinition({ id: C1, title: "C1", brief: "Sweep", kind: "task", parent: L }),
    new TaskDefinition({ id: FINAL, title: "Z", brief: "Wrap up", kind: "task", final: true }),
    task(),
  ]);

  return Struct.assign(graph, {
    attempts,
    loops: graph.loops.map((loop) => Loop.make(Struct.assign(loop, { round }))),
  });
};

const remoteRequests: Array<RemotePlacementRequest> = [];

const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    ConstellationWorktrees | TransferStorage | EventStore | RemotePlacements
  >
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(
        Layer.mergeAll(
          ConstellationWorktrees.layer,
          Layer.succeed(RemotePlacements)({
            request: (request) =>
              Effect.sync(() => {
                remoteRequests.push(request);

                return draft(request.task.id, `${request.id}:attempt`);
              }),
            resolve: () => Effect.void,
            watch: Stream.empty,
          })
        ).pipe(
          Layer.provideMerge(TransferStorage.layer(":memory:")),
          Layer.provideMerge(EventStore.layerSqlite(":memory:"))
        )
      )
    )
  );

interface DispatchInput {
  readonly key: string;
  readonly round: number;
  readonly previous?: Attempt;
  readonly taskId?: TaskId;
  readonly worker?: WorkerPlacement;
}

/** Dispatches with the real preparation against a Lead in `root`; the Attempt it would commit. */
const dispatch = Effect.fnUntraced(function* (input: DispatchInput) {
  const store = yield* EventStore;
  const model = yield* store.model;
  const graph = graphAt(input.round, input.previous === undefined ? [] : [input.previous]);
  const taskId = input.taskId ?? C1;

  if (!model.sessions.has(LEAD))
    yield* store
      .commit({
        commandId: null,
        decide: () =>
          Effect.succeed(
            decideSession(undefined, {
              type: "session.fork",
              session: patchSession(session(LEAD), { cwd: root }),
            }).events
          ),
      })
      .pipe(Effect.orDie);

  const seeded = yield* store.model;

  const record = planned([task()]);

  const attempts = yield* prepareWorkerAttempts(
    C.Dispatch.make({
      constellationId: CID,
      tasks: [{ taskId, worker: input.worker ?? WorkerPlacement.cases.New.make({ hostId: HOST }) }],
    }),
    { ...seeded, constellations: new Map([[CID, { ...record, graph }]]) },
    CommandId.make(input.key),
    {
      defaultWorker: () => WorkerPlacement.cases.New.make({ hostId: HOST }),
      prepareSession: (prep) =>
        Effect.succeed(
          Attempt.make(
            Struct.assign(draft(prep.task.id, `${prep.key}:attempt`), {
              sessionId: SessionId.make(`${prep.key}:worker`),
              worktree: prep.worktree.worktree,
              branch: prep.worktree.branch,
              base: prep.worktree.base,
              round: input.round,
              cause:
                prep.previous === null
                  ? AttemptCause.cases.Initial.make({})
                  : AttemptCause.cases.Followup.make({ ref: prep.previous.id }),
            })
          )
        ),
    }
  );

  return attempts[0]!;
});

const accepted = (attempt: Attempt) =>
  Attempt.make(Struct.assign(attempt, { state: "accepted" as const }));

const fixLands = (content = "fixed\n") =>
  Effect.promise(async () => {
    write(root, "README.md", content);

    return commitAll(root, content.trim());
  });

test(
  "Round 2 starts on the current head without a base; a retry within a Round keeps the worker's commits",
  () =>
    run(
      Effect.gen(function* () {
        const first = yield* dispatch({ key: "r1", round: 1 });
        const fixed = yield* fixLands();
        const second = yield* dispatch({ key: "r2", round: 2, previous: accepted(first) });

        expect(second.worktree).toBe(first.worktree);
        expect(yield* Effect.promise(() => head(second.worktree))).toBe(fixed);

        write(second.worktree, "work.txt", "half done\n");
        const own = yield* Effect.promise(() => commitAll(second.worktree, "Half done"));
        yield* fixLands("another fix\n");

        const failed = Attempt.make(Struct.assign(second, { state: "failed" as const }));
        const retried = yield* dispatch({ key: "r2b", round: 2, previous: failed });

        expect(retried.worktree).toBe(second.worktree);
        expect(yield* Effect.promise(() => head(retried.worktree))).toBe(own);
      })
    ),
  HEAVY_GIT_MS
);

test(
  "Round 2 refuses a worktree with uncommitted or unmerged work, says which, and leaves it alone",
  () =>
    run(
      Effect.gen(function* () {
        const first = yield* dispatch({ key: "r1", round: 1 });
        yield* fixLands();
        write(first.worktree, "notes.txt", "keep me\n");

        const again = (key: string) =>
          Effect.flip(dispatch({ key, round: 2, previous: accepted(first) }));

        const dirty = (yield* again("dirty")).findings[0];

        expect(dirty?.code).toBe("E-WORKTREE-BASE");
        expect(dirty?.message).toContain('it has uncommitted changes ("notes.txt")');
        expect(readFileSync(join(first.worktree, "notes.txt"), "utf8")).toBe("keep me\n");

        const own = yield* Effect.promise(() => commitAll(first.worktree, "Unmerged"));
        const diverged = (yield* again("diverged")).findings[0];

        expect(diverged?.code).toBe("E-WORKTREE-BASE");
        expect(diverged?.message).toContain("it has commits that base lacks");
        expect(yield* Effect.promise(() => head(first.worktree))).toBe(own);
      })
    ),
  HEAVY_GIT_MS
);

test(
  "a Round after cleanup removed the worktree makes it again on the current head, still Polaris's own",
  () =>
    run(
      Effect.gen(function* () {
        const storage = yield* TransferStorage;
        const first = yield* dispatch({ key: "r1", round: 1 });
        yield* Effect.promise(() => gitText(root, ["worktree", "remove", first.worktree]));
        const stored = decodePlacement((yield* storage.get("placements", `r1:${C1}`))!);
        yield* storage.put("placements", `r1:${C1}`, encodePlacement({ ...stored, removed: true }));

        yield* fixLands();
        const second = yield* dispatch({ key: "r2", round: 2, previous: accepted(first) });

        expect(existsSync(second.worktree)).toBe(true);
        const fixed = yield* fixLands("round 2 fix\n");
        const third = yield* dispatch({ key: "r3", round: 3, previous: accepted(second) });

        expect(third.worktree).toBe(first.worktree);
        expect(yield* Effect.promise(() => head(third.worktree))).toBe(fixed);
      })
    ),
  HEAVY_GIT_MS
);

test(
  "a new Round on another Host asks for the current head exactly; a retry within it doesn't",
  () =>
    run(
      Effect.gen(function* () {
        remoteRequests.length = 0;
        const worker = WorkerPlacement.cases.New.make({ hostId: AWAY });

        const first = Attempt.make(
          Struct.assign(draft(C1, "far"), { hostId: AWAY, round: 1, state: "accepted" as const })
        );

        const fixed = yield* fixLands();
        yield* dispatch({ key: "r2", round: 2, previous: first, worker });
        yield* dispatch({
          key: "r2b",
          round: 2,
          previous: Attempt.make(Struct.assign(first, { round: 2, state: "failed" as const })),
          worker,
        });

        expect(remoteRequests.map((r) => r.worker.base ?? null)).toEqual([fixed, null]);
      })
    ),
  HEAVY_GIT_MS
);

test(
  "the final Task is refused in a checkout that lacks the integrated work, and starts in one that has it",
  () =>
    run(
      Effect.gen(function* () {
        const behind = `${root}-lead`;
        yield* Effect.promise(() =>
          gitText(root, ["worktree", "add", "--quiet", "-b", "lead-source", behind])
        );
        const fixed = yield* fixLands();

        const final = (key: string) =>
          dispatch({
            key,
            round: 1,
            taskId: FINAL,
            worker: WorkerPlacement.cases.New.make({ hostId: HOST, worktree: behind }),
          });

        const refused = (yield* Effect.flip(final("z1"))).findings[0];

        expect(refused?.code).toBe("E-WORKTREE-BASE");
        expect(refused?.message).toContain(`lacks the integrated work at ${fixed}`);

        yield* Effect.promise(() => gitText(behind, ["merge", "--quiet", "--ff-only", fixed]));
        expect((yield* final("z2")).worktree).toBe(behind);
      })
    ),
  HEAVY_GIT_MS
);
