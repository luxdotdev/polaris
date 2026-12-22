import { expect, test } from "bun:test";
import { AttemptId, CommandId, type ConstellationCommand, ReviewAction } from "@polaris/protocol";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { Deferred, Effect, Fiber, Layer, Predicate } from "effect";
import { C, CID, LEAD, draft, report } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { setup, world, WORKER } from "../delivery/testing.ts";
import { ConstellationRuntime, type ConstellationRuntimeService } from "../runtime.ts";
import { Constellations } from "../service.ts";

const ATTEMPT = AttemptId.make("a1");

const graph = Effect.gen(function* () {
  return (yield* (yield* EventStore).model).constellations.get(CID)!.graph;
});

test("a retarget waits for an Accept that is still merging, so the merge and its record name one target", async () => {
  const entered = Effect.runSync(Deferred.make<void>());
  const release = Effect.runSync(Deferred.make<void>());
  const prepared: Array<ConstellationCommand["_tag"]> = [];
  /** The lead branch each Accept's preparation read, where the real one merges. */
  const mergedInto: Array<string | undefined> = [];

  const answer = {
    attempts: [draft()],
    newLeadSessionId: null,
    claimProbe: { dirtyPaths: [], branch: "polaris/A", head: "head" },
    recordedChecks: [],
  };

  const runtime: ConstellationRuntimeService = {
    prepare: (_binding, command, model) => {
      prepared.push(command._tag);

      if (Predicate.isTagged(command, "Retarget"))
        return Effect.succeed({
          ...answer,
          leadTarget: { branch: command.branch ?? "main", checkout: null, unmerged: [] },
        });

      if (!Predicate.isTagged(command, "Review")) return Effect.succeed(answer);

      mergedInto.push(model.constellations.get(CID)?.graph.leadBranch);

      return Effect.as(
        Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(release)),
        answer
      );
    },
    resumeWorking: () => Effect.void,
    afterCommit: () => Effect.void,
  };

  const w = world(":memory:", { runtime: Layer.succeed(ConstellationRuntime)(runtime) });

  const final = await w.run(
    Effect.gen(function* () {
      const graphs = yield* Constellations;
      const lead = { kind: "session" as const, sessionId: LEAD };

      const retarget = (branch: string) =>
        graphs.command(
          lead,
          CommandId.make(`retarget-${branch}`),
          C.Retarget.make({ constellationId: CID, branch })
        );

      yield* setup();
      yield* retarget("before");
      yield* graphs.command(
        { kind: "session", sessionId: WORKER },
        CommandId.make("claim"),
        C.WorkerClaim.make({ constellationId: CID, attemptId: ATTEMPT, claim: report() })
      );

      const accept = yield* Effect.forkChild(
        graphs.command(
          lead,
          CommandId.make("accept"),
          C.Review.make({
            constellationId: CID,
            attemptId: ATTEMPT,
            revision: (yield* graph).attempts[0]!.revision,
            action: ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] }),
          })
        )
      );

      yield* Deferred.await(entered);
      const scheduler = new EffectStepScheduler();
      const moved = scheduler.fork(retarget("after"));
      yield* Effect.gen(function* () {
        scheduler.pump();
        expect(moved.pollUnsafe()).toBeUndefined();
        expect((yield* graph).leadBranch).toBe("before");
        expect(prepared.at(-1)).toBe("Review");

        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(accept);
        yield* Effect.promise(() => scheduler.runNow(Fiber.join(moved)));
      }).pipe(Effect.ensuring(Effect.sync(() => scheduler.teardown())));

      return yield* graph;
    })
  );

  expect(mergedInto).toEqual(["before"]);
  expect(final.attempts[0]).toMatchObject({ state: "accepted", mergedHead: "head" });
  expect(final.leadBranch).toBe("after");
  expect(prepared.slice(-2)).toEqual(["Review", "Retarget"]);
});
