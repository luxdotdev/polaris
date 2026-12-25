import { expect, test } from "bun:test";
import {
  Attempt,
  AttemptCause,
  DomainEvent,
  ExitCondition,
  PlanOperation,
  SessionId,
  TaskId,
} from "@polaris/protocol";
import { Effect, Layer, Struct } from "effect";
import { attemptData } from "../constellation/data.ts";
import { wait } from "../constellation/delivery/testing.ts";
import { loopChecksLayer } from "../constellation/loop/host.ts";
import {
  acceptOf,
  C1,
  claimOf,
  dispatchOf,
  F,
  firstRound,
  L,
  mapFix,
} from "../constellation/loop/loop.testing.ts";
import { LoopRunner, loopRunnerLayer } from "../constellation/loop/runner.ts";
import { ConstellationOwner } from "../constellation/runtime.ts";
import { ConstellationWorktrees } from "../constellation/worktrees.ts";
import { decideConstellation } from "../engine/constellation.ts";
import { A, B, C, CID, ctx, draft, HOST, task, WS } from "../engine/constellation.testing.ts";
import { gitText } from "../git/git.ts";
import { commitAll, HEAVY_GIT_MS, write } from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { v } from "./decider.testing.ts";
import {
  atMedium,
  CODE,
  commit,
  count,
  found,
  leadAgrees,
  placed,
  registered,
  repo,
} from "./label.testing.ts";
import { fixtureSession, layerAt, start } from "./service.testing.ts";

const world = loopRunnerLayer.pipe(
  Layer.provideMerge(loopChecksLayer),
  Layer.provide(Layer.mock(ConstellationWorktrees)({})),
  Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
  Layer.provideMerge(layerAt(":memory:"))
);

const storeRecord = EventStore.use((store) =>
  Effect.map(store.model, (model) => model.constellations.get(CID)!)
);

const apply = Effect.fnUntraced(function* (
  command: Parameters<typeof decideConstellation>[1],
  context: Parameters<typeof decideConstellation>[2] = ctx(),
  legacy = false
) {
  const decision = decideConstellation(yield* storeRecord, command, context);

  if (decision.rejection !== null) return yield* Effect.die(decision.rejection);

  const events = legacy
    ? decision.events.map((event) =>
        DomainEvent.guards.AttemptAccepted(event)
          ? DomainEvent.cases.AttemptAccepted.make(Struct.omit(event, ["acceptedInLoop"]))
          : event
      )
    : decision.events;

  yield* commit(events);
});

const accept = Effect.fnUntraced(function* (attempt: Attempt, head: string, legacy = false) {
  yield* apply(...claimOf(attempt, [], head));
  const claimed = (yield* storeRecord).graph.attempts.find(({ id }) => id === attempt.id)!;

  yield* apply(...acceptOf(attempt, claimed.revision, head), legacy);
});

const journal = EventStore.use((store) =>
  Effect.gen(function* () {
    const events = yield* store.readConstellationEvents({
      constellationId: CID,
      after: 0,
      upTo: (yield* store.model).sequence,
    });

    return events.map(({ event }) => event);
  })
);

const reading = Effect.fnUntraced(function* (round: number) {
  const store = yield* EventStore;

  yield* (yield* LoopRunner).refresh(CID);
  yield* wait(() =>
    storeRecord.pipe(
      Effect.map(
        ({ graph }) =>
          graph.loops[0]?.rounds.some((r) => r.round === round && r.reading !== null) === true
      ),
      Effect.provideService(EventStore, store)
    )
  );

  return (yield* journal).find(
    (event) => DomainEvent.guards.LoopChecked(event) && event.round === round
  );
});

const prepare = Effect.fnUntraced(function* (
  root: string,
  outside: string,
  base: string,
  head: string
) {
  const until = ExitCondition.cases.Count.make({ of: atMedium, atMost: 0 });
  const { events, record } = firstRound(until, [], [{ taskId: A, base, head }]);
  const worker = record.graph.attempts.find(({ taskId }) => taskId === C1)!;

  const claimedAt = events.findIndex(
    (event) => DomainEvent.guards.AttemptClaimed(event) && event.attemptId === worker.id
  );

  yield* registered(root, outside, root);
  yield* commit([
    DomainEvent.cases.SessionCreated.make({
      session: fixtureSession(worker.sessionId, WS, "codex", null, { cwd: root, worktreeId: null }),
    }),
    ...placed(events.slice(0, claimedAt), root, head, base),
  ]);
  yield* start(worker.sessionId);
  const report = yield* found(worker.sessionId, "values.ts", 1);

  expect(report.vulnerabilities.get(v(1))?.preExisting).toBe(true);
  yield* leadAgrees(1);
  expect((yield* count)?.count).toBe(0);

  return worker;
});

const fixInRound = Effect.fnUntraced(function* (
  root: string,
  base: string,
  head: string,
  legacy: boolean
) {
  yield* apply(mapFix);

  const fix = new Attempt({
    ...attemptData(draft(F, "fix", SessionId.make("fix-worker"))),
    worktree: root,
    base,
  });

  yield* apply(...dispatchOf(fix));
  yield* accept(fix, head, legacy);

  return fix.id;
});

const moveAndCancel = Effect.fnUntraced(function* () {
  yield* apply(
    C.Plan.make({
      constellationId: CID,
      operations: [PlanOperation.cases.Add.make({ task: task(B) })],
    })
  );
  yield* apply(
    C.Plan.make({
      constellationId: CID,
      operations: [
        PlanOperation.cases.Edit.make({ taskId: F, revision: 0, task: { parent: B } }),
        PlanOperation.cases.Cancel.make({ taskId: B, revision: 0 }),
      ],
    })
  );
});

const restore = async (root: string) => {
  write(root, "consumer.ts", "export const enabled = false;\n");

  return commitAll(root, "Restore the caller without removing the fix from history");
};

test.each([
  { history: "missing", moved: false, legacy: false },
  { history: "restored", moved: false, legacy: false },
  { history: "unavailable", moved: false, legacy: false },
  { history: "restored after moving and canceling its Task", moved: true, legacy: false },
  {
    history: "restored after moving and canceling its Task (legacy acceptance)",
    moved: true,
    legacy: true,
  },
])(
  "a Count includes the finding when an accepted Round fix is $history",
  ({ history, moved, legacy }) =>
    repo(async (root, outside, base) => {
      write(root, "settings.ts", "export const limit = 12;\n");
      const original = await commitAll(root, "Review the settings");

      await Effect.runPromise(
        Effect.gen(function* () {
          const worker = yield* prepare(root, outside, base, original);

          const fixed = yield* Effect.promise(async () => {
            if (history === "unavailable") return "f".repeat(40);
            write(root, "consumer.ts", "export { value1 } from './values';\n");

            return commitAll(root, "Call into the existing module as part of a fix");
          });

          const fixId = yield* fixInRound(root, original, fixed, legacy);

          if (moved) {
            yield* moveAndCancel();
            expect((yield* storeRecord).graph.tasks.find(({ id }) => id === F)).toMatchObject({
              parent: B,
              canceled: true,
            });
          }

          const head = yield* Effect.promise(async () => {
            if (history.startsWith("restored")) return restore(root);

            if (history === "missing") await gitText(root, ["switch", "--detach", original]);

            return original;
          });

          yield* accept(worker, original);

          expect((yield* count)?.count).toBe(1);

          const accepted = (yield* journal)
            .filter(DomainEvent.guards.AttemptAccepted)
            .find((event) => event.attemptId === fixId);

          expect(accepted?.mergedHead).toBe(fixed);
          expect(accepted?.acceptedInLoop).toEqual(legacy ? undefined : { taskId: L, round: 1 });

          const first = { base: original, head: fixed };
          const blocked = { reading: { count: 1 }, met: false };

          expect(yield* reading(1)).toMatchObject({
            ...blocked,
            basis: { head: original, acceptedChanges: [first] },
          });

          const again = new Attempt({
            ...attemptData(
              draft(
                C1,
                "loop-a2",
                worker.sessionId,
                AttemptCause.cases.Followup.make({ ref: worker.id })
              )
            ),
            worktree: root,
            base: head,
          });

          yield* apply(...dispatchOf(again));

          const second = yield* Effect.promise(() => {
            write(root, "limits.ts", "export const maximum = 24;\n");

            return commitAll(root, "Record the second Round's settings");
          });

          yield* accept(again, second);
          expect(yield* reading(2)).toMatchObject({
            ...blocked,
            basis: { head: original, acceptedChanges: [first, { base: head, head: second }] },
          });
        }).pipe(Effect.provide(world))
      );
    }),
  HEAVY_GIT_MS
);

/** Task A changes values.ts, B follows it in consumer.ts, and the Loop depends on B alone. */
const followed = Effect.fnUntraced(function* (
  root: string,
  outside: string,
  original: string,
  reviews: NonNullable<Parameters<typeof firstRound>[2]>,
  parents?: Parameters<typeof firstRound>[3]
) {
  const until = ExitCondition.cases.Count.make({ of: atMedium, atMost: 0 });
  const { events, record } = firstRound(until, [], reviews, parents);
  const worker = record.graph.attempts.find(({ taskId }) => taskId === C1)!;
  const followup = reviews.at(-1)!;

  const claimedAt = events.findIndex(
    (event) => DomainEvent.guards.AttemptClaimed(event) && event.attemptId === worker.id
  );

  yield* registered(root, outside, root);
  yield* commit([
    DomainEvent.cases.SessionCreated.make({
      session: fixtureSession(worker.sessionId, WS, "codex", null, { cwd: root, worktreeId: null }),
    }),
    ...placed(events.slice(0, claimedAt), root, followup.base, original),
  ]);
  yield* start(worker.sessionId);
  yield* found(worker.sessionId, "values.ts", 17);
  const report = yield* found(worker.sessionId, "README.md", 1);

  // Only a verified label has one to agree with: the changed value's keeps counting.
  yield* leadAgrees(2);

  return {
    labels: [1, 2].map((id) => report.vulnerabilities.get(v(id))?.preExisting === true),
    count: (yield* count)?.count,
  };
});

const PARENT = TaskId.make("P1");

test.each([
  { link: "the follow-up depends on it", by: "task", moved: true },
  { link: "the follow-up's parent depends on it", by: "parent", moved: true },
  { link: "the Loop's parent depends on it", by: "loopParent", moved: true },
  { link: "the follow-up only starts from its commit", by: "none", moved: false },
])(
  "V-76: a Loop on a follow-up counts what the change under it added, when $link",
  ({ by, moved }) =>
    repo(async (root, outside, original) => {
      write(root, "values.ts", `${CODE}export const added = 42;\n`);
      const change = await commitAll(root, "Add a value");
      let base = change;

      if (moved) {
        write(root, "banner.ts", "export const title = 'Example';\n");
        base = await commitAll(root, "Move the branch on");
      }

      write(root, "consumer.ts", "export const enabled = true;\n");
      const head = await commitAll(root, "Follow up elsewhere");

      const result = await Effect.runPromise(
        followed(
          root,
          outside,
          original,
          [
            { taskId: A, base: original, head: change, upstream: true },
            {
              taskId: B,
              base,
              head,
              deps: by === "task" ? [A] : [],
              ...(by === "parent" && { parent: PARENT }),
            },
          ],
          by === "parent" || by === "loopParent"
            ? { tasks: [task(PARENT, [A])], ...(by === "loopParent" && { ofLoop: PARENT }) }
            : undefined
        ).pipe(Effect.provide(world))
      );

      expect(result).toEqual({ labels: [false, true], count: 1 });
    }),
  HEAVY_GIT_MS
);
