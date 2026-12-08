import { expect, test } from "bun:test";
import { Attempt, AttemptCause, DomainEvent, ExitCondition, SessionId } from "@polaris/protocol";
import { Effect, Layer } from "effect";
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
  mapFix,
} from "../constellation/loop/loop.testing.ts";
import { LoopRunner, loopRunnerLayer } from "../constellation/loop/runner.ts";
import { ConstellationOwner } from "../constellation/runtime.ts";
import { ConstellationWorktrees } from "../constellation/worktrees.ts";
import { decideConstellation } from "../engine/constellation.ts";
import { A, CID, ctx, draft, HOST, WS } from "../engine/constellation.testing.ts";
import { gitText } from "../git/git.ts";
import { commitAll, HEAVY_GIT_MS, write } from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { v } from "./decider.testing.ts";
import { atMedium, commit, count, found, placed, registered, repo } from "./label.testing.ts";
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
  context: Parameters<typeof decideConstellation>[2] = ctx()
) {
  const decision = decideConstellation(yield* storeRecord, command, context);

  if (decision.rejection !== null) return yield* Effect.die(decision.rejection);
  yield* commit(decision.events);
});

const accept = Effect.fnUntraced(function* (attempt: Attempt, head: string) {
  yield* apply(...claimOf(attempt, [], head));
  const claimed = (yield* storeRecord).graph.attempts.find(({ id }) => id === attempt.id)!;

  yield* apply(...acceptOf(attempt, claimed.revision, head));
});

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

  const events = yield* store.readConstellationEvents({
    constellationId: CID,
    after: 0,
    upTo: (yield* store.model).sequence,
  });

  return events
    .map(({ event }) => event)
    .find((event) => DomainEvent.guards.LoopChecked(event) && event.round === round);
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
  expect((yield* count)?.count).toBe(0);

  return worker;
});

const fixInRound = Effect.fnUntraced(function* (root: string, base: string, head: string) {
  yield* apply(mapFix);

  const fix = new Attempt({
    ...attemptData(draft(F, "fix", SessionId.make("fix-worker"))),
    worktree: root,
    base,
  });

  yield* apply(...dispatchOf(fix));
  yield* accept(fix, head);
});

test.each(["missing", "restored", "unavailable"] as const)(
  "a Count includes the finding when an accepted Round fix is %s",
  (history) =>
    repo(async (root, outside, base) => {
      write(root, "README.md", "Accepted notes\n");
      const original = await commitAll(root, "Review the notes");

      await Effect.runPromise(
        Effect.gen(function* () {
          const worker = yield* prepare(root, outside, base, original);

          const fixed = yield* Effect.promise(async () => {
            if (history === "unavailable") return "f".repeat(40);
            write(root, "consumer.ts", "export { value1 } from './values';\n");

            return commitAll(root, "Call into the existing module as part of a fix");
          });

          yield* fixInRound(root, original, fixed);

          const head = yield* Effect.promise(async () => {
            if (history === "restored") {
              write(root, "consumer.ts", "export const enabled = false;\n");

              return commitAll(root, "Restore the caller without removing the fix from history");
            }

            if (history === "missing") await gitText(root, ["switch", "--detach", original]);

            return original;
          });

          yield* accept(worker, original);

          expect((yield* count)?.count).toBe(1);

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
            write(root, "notes.txt", "Round 2 notes\n");

            return commitAll(root, "Record the second Round's notes");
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
