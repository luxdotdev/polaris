import { expect, test } from "bun:test";
import { Command, type CommandId, TurnId, TurnTrigger } from "@polaris/protocol";
import { Effect } from "effect";
import { CID, LEAD } from "../../engine/constellation.testing.ts";
import { CONTINUE_PROMPT } from "../../engine/decider.ts";
import { waitUntil } from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { hasWorkerAdmission } from "../../resources/workerAdmission.ts";
import { EventStore } from "../../store/EventStore.ts";
import { resetReceipt } from "../../store/resetReceipt.ts";
import { paired } from "./quota.testing.ts";
import {
  RESET_MS,
  assign,
  openTurn,
  ownerCommand,
  plan,
  run,
  seed,
  settle,
  worker,
  type WrapStore,
} from "./resume.testing.ts";

// Let the real Existing dispatch win after admission preflight but before the real quota commit.
const commitRace = () => {
  let pending: { commandId: CommandId | null; ahead: Effect.Effect<void> } | undefined;
  let finished = false;

  const wrap: WrapStore = (store) => ({
    ...store,
    commit: (input) => {
      const next = pending;

      if (next === undefined || next.commandId !== input.commandId) return store.commit(input);
      pending = undefined;

      return next.ahead.pipe(
        Effect.andThen(store.commit(input)),
        Effect.ensuring(
          Effect.sync(() => {
            finished = true;
          })
        )
      );
    },
  });

  return {
    wrap,
    before: (commandId: CommandId | null, ahead: Effect.Effect<void>) => {
      pending = { commandId, ahead };
    },
    finished: () => finished,
  };
};

test.each(["native report", "reset timer"] as const)(
  "a standalone %s stays Limited when an unadmitted Existing assignment wins before commit",
  (path) => {
    const race = commitRace();

    return run(
      (f) =>
        Effect.gen(function* () {
          const id = worker.sessionId;
          const store = yield* EventStore;
          yield* seed(LEAD);
          yield* seed(id);
          yield* plan(paired);

          if (path === "reset timer") {
            yield* ownerCommand(
              Command.cases.SetResumeAtReset.make({ sessionId: id, resumeAtReset: true })
            );
          }

          const turnId = yield* openTurn(f, id);
          const held = yield* f.holdLimit(id, turnId);
          expect(held.sessions.get(id)?.turns.at(-1)?.workerAttemptId).toBeNull();
          expect(held.constellations.get(CID)?.graph.attempts).toEqual([]);

          if (path === "reset timer")
            yield* waitUntil(f.armed, 500, "the standalone reset is armed");

          const reset = resetReceipt(id, turnId, 0);
          race.before(
            path === "reset timer" ? reset : null,
            assign(worker).pipe(Effect.provideService(EventStore, store), Effect.orDie)
          );
          const live = f.driver.latest(id)!;

          if (path === "reset timer") yield* f.clock.adjust(RESET_MS);
          else
            live.emit(
              HarnessEvent.TurnStarted({
                turnId: TurnId.make("late-native"),
                prompt: null,
                trigger: TurnTrigger.cases.BackgroundTasksReported.make({
                  tasks: [{ id: "report", kind: "command" }],
                }),
              })
            );
          yield* waitUntil(
            race.finished,
            500,
            "the quota commit returned after the competing assignment"
          );
          const model = yield* store.model;
          const record = model.sessions.get(id)!;
          expect(model.constellations.get(CID)?.graph.attempts[0]).toMatchObject({
            id: worker.id,
            state: "working",
          });
          expect(hasWorkerAdmission(store, id)).toBe(false);
          expect(f.held()).toBe(0);
          expect(yield* store.hasCommandReceipt(reset)).toBe(false);
          expect(record.session.state).toBe("limited");
          expect(record.turns.map((turn) => turn.id)).toEqual([turnId]);
          const sends = () => f.driver.sessions.flatMap((s) => s.turns);
          expect(sends()).toHaveLength(1);

          if (path === "native report") {
            yield* waitUntil(
              () => live.interrupts === 1,
              500,
              "the unadmitted report was interrupted"
            );

            return;
          }

          yield* settle(worker);
          yield* waitUntil(
            () => sends().length === 2,
            2_000,
            "the same reset retries after settlement"
          );
          expect(sends()[1]).toMatchObject({ turnId, prompt: CONTINUE_PROMPT });
          expect(yield* store.hasCommandReceipt(reset)).toBe(true);
        }),
      race.wrap
    );
  }
);
