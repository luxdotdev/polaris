import { expect } from "bun:test";
import { CommandId, type EventEnvelope, SweepCoverage, SweepId } from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer, Predicate, Queue } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { v } from "../../vulnerabilities/decider.testing.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { TWO } from "./testing.ts";

const confirmId = CommandId.make("confirm-in-group");

const fixId = CommandId.make("fix-in-group");

const groupedStore = () => {
  const enqueued = Effect.runSync(Queue.unbounded<CommandId>());
  const prior: Array<ReadonlyArray<EventEnvelope>> = [];

  const store = Layer.effect(
    EventStore,
    Effect.map(
      EventStore,
      (sqlite) =>
        ({
          ...sqlite,
          commit: (options) => {
            const id = options.commandId;

            if (id !== confirmId && id !== fixId) return sqlite.commit(options);

            return Effect.gen(function* () {
              // The real commit enqueues synchronously before suspending on its receipt.
              const writer = yield* sqlite
                .commit({
                  ...options,
                  decide: (model, protect, staged, assigned) => {
                    if (id === fixId) prior.push(staged ?? []);

                    return options.decide(model, protect, staged, assigned);
                  },
                })
                .pipe(Effect.forkChild({ startImmediately: true }));

              yield* Queue.offer(enqueued, id);

              return yield* Fiber.join(writer);
            });
          },
        }) satisfies EventStore["Service"]
    )
  ).pipe(Layer.provide(EventStore.layerSqlite(":memory:")));

  return { enqueued, prior, layer: Layer.provideMerge(Vulnerabilities.layer, store) };
};

export const confirmInGroupCommit = <E>(
  seed: Effect.Effect<void, E, EventStore | Vulnerabilities>
) => {
  const { enqueued, prior, layer } = groupedStore();

  return Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      const store = yield* EventStore;
      const vulnerabilities = yield* Vulnerabilities;
      const { workspaceId, caller } = yield* vulnerabilities.agent(TWO);
      const claimed = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      // Hold the writer on an empty commit so both commands queue for the next drain.
      const blocker = yield* store
        .commit({
          commandId: null,
          decide: () =>
            Effect.andThen(Deferred.succeed(claimed, undefined), Deferred.await(release)).pipe(
              Effect.as([])
            ),
        })
        .pipe(Effect.forkScoped);

      yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));
      yield* Deferred.await(claimed);

      const confirm = yield* vulnerabilities
        .command({
          workspaceId,
          caller,
          commandId: confirmId,
          command: VulnerabilityCommand.FinishSweep({
            coverage: new SweepCoverage({ clean: ["src/api"], notChecked: [] }),
            noLongerFinds: [v(1)],
          }),
        })
        .pipe(Effect.forkScoped);

      const first = yield* Queue.take(enqueued);

      const fix = yield* vulnerabilities
        .command({
          workspaceId,
          caller,
          commandId: fixId,
          command: VulnerabilityCommand.Update({
            vulnerabilityId: v(1),
            evidence: null,
            suggestedFix: null,
            fix: { commit: "0a1b2c3d", note: null },
            proposeDismissal: null,
            links: [],
          }),
        })
        .pipe(Effect.flip, Effect.forkScoped);

      const second = yield* Queue.take(enqueued);

      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(blocker);
      const confirmed = yield* Fiber.join(confirm);
      const refusal = yield* Fiber.join(fix);

      expect([first, second]).toEqual([confirmId, fixId]);
      expect(prior).toHaveLength(1);

      const finish = prior[0]!
        .map(({ event }) => event)
        .find((event) => Predicate.isTagged(event, "SweepFinished"));

      expect(finish?.sweepId).toBe(SweepId.make("S-4"));
      expect(confirmed.vulnerabilities.get(v(1))?.fixedBy).toBe(finish?.sweepId);
      expect(confirmed.vulnerabilities.get(v(1))?.fixes).toHaveLength(1);
      expect(refusal).toMatchObject({
        code: "E-NOT-OPEN",
        message: "V-1 is Fixed; recording a fix needs an Open Vulnerability",
      });
    }).pipe(Effect.scoped, Effect.provide(layer))
  );
};
