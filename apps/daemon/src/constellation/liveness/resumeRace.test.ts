import { expect, test } from "bun:test";
import { Command, type CommandId, type SessionId, TurnId, TurnTrigger } from "@polaris/protocol";
import { Deferred, Effect } from "effect";
import { CID, LEAD } from "../../engine/constellation.testing.ts";
import { CONTINUE_PROMPT } from "../../engine/decider.ts";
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
const commitRace = (sessionId: SessionId) => {
  let pending: { commandId: CommandId | null; ahead: Effect.Effect<void> } | undefined;
  const finished = Deferred.makeUnsafe<void>();

  const wrap: WrapStore = (store) => ({
    ...store,
    commit: (input) => {
      const next = pending;

      if (
        next === undefined ||
        next.commandId !== input.commandId ||
        input.readTurnAssignment !== sessionId
      )
        return store.commit(input);
      pending = undefined;

      return next.ahead.pipe(
        Effect.andThen(store.commit(input)),
        Effect.ensuring(Deferred.succeed(finished, undefined))
      );
    },
  });

  return {
    wrap,
    before: (commandId: CommandId | null, ahead: Effect.Effect<void>) => {
      pending = { commandId, ahead };
    },
    finished: Deferred.await(finished),
  };
};

test.each(["native report", "reset timer"] as const)(
  "a standalone %s stays Limited when an unadmitted Existing assignment wins before commit",
  (path) => {
    const race = commitRace(worker.sessionId);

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

          if (path === "reset timer") yield* f.awaitSleep(RESET_MS);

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
          yield* race.finished;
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
            yield* f.awaitInterrupt(id);

            return;
          }

          yield* settle(worker);
          yield* f.awaitSend(id, 2);
          expect(sends()[1]).toMatchObject({ turnId, prompt: CONTINUE_PROMPT });
          expect(yield* store.hasCommandReceipt(reset)).toBe(true);
        }),
      race.wrap
    );
  }
);
